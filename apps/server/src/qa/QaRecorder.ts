import {
  PREVIEW_RECORDING_STOP_TIMEOUT_MS,
  type PreviewAutomationRecordingStatus,
  type PreviewAutomationStatus,
  type PreviewTabId,
  type QaReplayStep,
  type QaRun,
  type QaRunError,
  type ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";

import * as ServerConfig from "../config.ts";
import type * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as PreviewAutomationBroker from "../mcp/PreviewAutomationBroker.ts";
import { claimPreviewRecording } from "../mcp/toolkits/preview/recordingClaim.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as PreviewAgentActivity from "../preview/PreviewAgentActivity.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import { threadProvidedSecretsInOrder } from "./providedSecrets.ts";
import { capturePage } from "./qaCapture.ts";
import { hideSecrets } from "./qaReplay.ts";
import * as QaRuns from "./QaRuns.ts";

const errorReason = (error: unknown) =>
  typeof error === "object" &&
  error !== null &&
  "message" in error &&
  typeof error.message === "string"
    ? error.message
    : "The browser could not record.";

/**
 * Records the whole run without the agent asking: the first browser open starts the video, and
 * the end of the turn (or `qa_report_finish`) stops it and writes the reports.
 */
export class QaRecorder extends Context.Service<
  QaRecorder,
  {
    readonly browserOpened: (
      scope: McpInvocationContext.McpThreadInvocationScope,
      opened: PreviewAutomationStatus,
    ) => Effect.Effect<void>;
    /** Starts the run's video on this tab, once per thread. */
    readonly startVideo: (
      scope: McpInvocationContext.McpThreadInvocationScope,
      tabId: PreviewTabId,
    ) => Effect.Effect<void>;
    /** Logs one browser action for reports, with a picture of the page when it failed. */
    readonly actionPerformed: (
      scope: McpInvocationContext.McpThreadInvocationScope,
      action: {
        readonly description: string;
        readonly error: string | null;
        readonly tabId: PreviewTabId | undefined;
      },
    ) => Effect.Effect<void>;
    /** The project's app notes for the page the agent opened; null with none. */
    readonly notesFor: (threadId: ThreadId, pageUrl: string | null) => Effect.Effect<string | null>;
    /** Keeps a secure-card value out of everything the thread's runs save. */
    readonly rememberSecret: (threadId: ThreadId, value: string) => Effect.Effect<void>;
    /** Logs a step the agent took, with the user's passwords written as placeholders. */
    readonly stepPerformed: (threadId: ThreadId, step: QaReplayStep) => Effect.Effect<void>;
    /** Closes a run that has results and starts the next one, for a retest. */
    readonly startRun: (
      scope: McpInvocationContext.McpThreadInvocationScope,
    ) => Effect.Effect<{ readonly run: QaRun; readonly started: boolean }, QaRunError>;
    /** Finishes the thread's open run of this kind (default exploratory). */
    readonly finish: (
      threadId: ThreadId,
      kind?: QaRun["kind"],
    ) => Effect.Effect<QaRun | null, QaRunError>;
  }
>()("t3/qa/QaRecorder") {}

const make = Effect.gen(function* () {
  const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
  const qaRuns = yield* QaRuns.QaRuns;
  const activity = yield* PreviewAgentActivity.PreviewAgentActivity;
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const managedFolders = yield* ManagedProjectFolders.ManagedProjectFolders;
  const recordings = new Map<
    ThreadId,
    { readonly scope: McpInvocationContext.McpThreadInvocationScope; readonly tabId: PreviewTabId }
  >();

  const browserOpened = Effect.fn("QaRecorder.browserOpened")(
    function* (
      scope: McpInvocationContext.McpThreadInvocationScope,
      opened: PreviewAutomationStatus,
    ) {
      yield* qaRuns.ensureRun(scope.thread.threadId, { site: opened.url });
      if (opened.tabId !== null) yield* startVideo(scope, opened.tabId);
    },
    Effect.catch((error) => Effect.logWarning("QA run could not start", { error })),
  );

  const startVideo = Effect.fn("QaRecorder.startVideo")(
    function* (scope: McpInvocationContext.McpThreadInvocationScope, tabId: PreviewTabId) {
      const threadId = scope.thread.threadId;
      if (recordings.has(threadId)) return;
      yield* broker
        .invoke<PreviewAutomationRecordingStatus>({
          scope,
          operation: "recordingStart",
          input: {},
          tabId,
        })
        .pipe(
          Effect.flatMap((status) =>
            Effect.gen(function* () {
              recordings.set(threadId, { scope, tabId });
              if (status.startedAt) yield* qaRuns.markRecordingStarted(threadId, status.startedAt);
            }),
          ),
          Effect.catch((error) => qaRuns.markVideoUnavailable(threadId, errorReason(error))),
        );
    },
    Effect.catch((error) => Effect.logWarning("QA video could not start", { error })),
  );

  const stepPerformed = Effect.fn("QaRecorder.stepPerformed")(
    function* (threadId: ThreadId, step: QaReplayStep) {
      const saved =
        step.kind === "type"
          ? {
              ...step,
              text: hideSecrets(
                step.text,
                yield* threadProvidedSecretsInOrder(threads, threadId).pipe(
                  Effect.orElseSucceed(() => []),
                ),
              ),
            }
          : step;
      yield* qaRuns.appendStep(threadId, saved);
    },
    Effect.catch((error) => Effect.logWarning("QA step was not logged", { error })),
  );

  const actionPerformed = Effect.fn("QaRecorder.actionPerformed")(
    function* (
      scope: McpInvocationContext.McpThreadInvocationScope,
      action: {
        readonly description: string;
        readonly error: string | null;
        readonly tabId: PreviewTabId | undefined;
      },
    ) {
      const timestamp = DateTime.formatIso(yield* DateTime.now);
      // A page that cannot be pictured must not hold up or change the agent's error.
      const png =
        action.error === null
          ? null
          : yield* capturePage(broker, scope, action.tabId).pipe(
              Effect.map((captured) => captured.png),
              Effect.timeoutOption("8 seconds"),
              Effect.map(Option.getOrNull),
              Effect.catchCause(() => Effect.succeed(null)),
            );
      yield* qaRuns.appendAction(scope.thread.threadId, {
        timestamp,
        description: action.description,
        error: action.error,
        png,
      });
    },
    // Logging must never change what the agent's browser action returns, even on a defect.
    Effect.catchCause((cause) => Effect.logWarning("QA action was not logged", { cause })),
  );

  const stopRecording = Effect.fn("QaRecorder.stopRecording")(function* (threadId: ThreadId) {
    const recording = recordings.get(threadId);
    if (!recording) return;
    recordings.delete(threadId);
    yield* broker
      .invoke<unknown>({
        scope: recording.scope,
        operation: "recordingStop",
        input: { transferToEnvironment: true },
        tabId: recording.tabId,
        timeoutMs: PREVIEW_RECORDING_STOP_TIMEOUT_MS,
      })
      .pipe(
        Effect.flatMap((response) => claimPreviewRecording(threadId, response)),
        Effect.provideService(ServerConfig.ServerConfig, config),
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.flatMap((video) =>
          qaRuns.attachVideo(threadId, { sourcePath: video.path, sizeBytes: video.sizeBytes }),
        ),
        Effect.catch((error) => qaRuns.markVideoUnavailable(threadId, errorReason(error))),
      );
  });

  // "No project" threads live in the scratch project, so a run there belongs to no project.
  const projectOf = Effect.fn("QaRecorder.projectOf")(
    function* (threadId: ThreadId) {
      const shell = yield* threads.getThreadShell(threadId);
      if (shell === null) return null;
      return (yield* managedFolders.isScratchProject(shell.projectId)) ? null : shell.projectId;
    },
    Effect.orElseSucceed(() => null),
  );

  const finish = Effect.fn("QaRecorder.finish")(function* (
    threadId: ThreadId,
    kind: QaRun["kind"] = "exploratory",
  ) {
    const open = yield* qaRuns.openRun(threadId);
    // An agent's turn ending must not stop a replay's video or close its run.
    if (open !== null && open.kind !== kind) return null;
    yield* stopRecording(threadId);
    return yield* qaRuns.finishRun(threadId, { projectId: yield* projectOf(threadId), kind });
  });

  const startRun = Effect.fn("QaRecorder.startRun")(function* (
    scope: McpInvocationContext.McpThreadInvocationScope,
  ) {
    const threadId = scope.thread.threadId;
    if (yield* qaRuns.hasResults(threadId)) yield* finish(threadId);
    const result = yield* qaRuns.startRun(threadId);
    // A tab that is already open will not be opened again, so its video starts here.
    yield* broker.invoke<PreviewAutomationStatus>({ scope, operation: "status", input: {} }).pipe(
      Effect.flatMap((status) =>
        status.tabId === null ? Effect.void : startVideo(scope, status.tabId),
      ),
      Effect.ignore,
    );
    return result;
  });

  const turns = yield* activity.changes;
  yield* PubSub.take(turns).pipe(
    Effect.flatMap((change) =>
      change.active
        ? Effect.void
        : finish(change.threadId).pipe(
            Effect.catch((error) => Effect.logWarning("QA run could not finish", { error })),
          ),
    ),
    Effect.forever,
    Effect.forkScoped,
  );

  return QaRecorder.of({
    browserOpened,
    startVideo,
    stepPerformed,
    startRun,
    finish,
    actionPerformed,
    notesFor: qaRuns.notesFor,
    rememberSecret: qaRuns.rememberSecret,
  });
});

export const layer = Layer.effect(QaRecorder, make);
