import {
  QaRun,
  QaRunError,
  type PreviewAutomationActionEvent,
  type PreviewAutomationConsoleEntry,
  type PreviewAutomationNetworkEntry,
  type QaCheck,
  type QaDataRow,
  type QaLearned,
  qaSiteOrigin,
  type QaRunNotes,
  type QaVisualResult,
  type QaEvidenceRecordInput,
  QaReplayStep,
  type QaRunDeleteInput,
  type QaRunDeleteResult,
  type QaRunsSnapshot,
  type ProjectId,
  type QaScenario,
  type QaSuiteId,
  type ThreadId,
} from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as PreviewDiagnostics from "../preview/PreviewDiagnostics.ts";
import { allSteps, type QaIssue, renderGithubIssue, renderJiraIssue } from "./qaIssueText.ts";
import { zipStore } from "./qaZip.ts";
import {
  applyLearned,
  deliveredNotes,
  parseNotes,
  QA_NOTES_FILE,
  renderNotes,
} from "./qaNotes.logic.ts";
import {
  decodeActionEntry,
  encodeActionEntry,
  QA_ACTION_LOG_FILE,
  QA_MAX_FAILURE_SCREENSHOTS,
  type QaActionEntry,
} from "./qaActionLog.ts";
import {
  decodeLogEntry,
  decodeResultErrors,
  encodeLogEntry,
  encodeResultErrors,
  logWindow,
  QA_ERROR_LOG_FILE,
  QA_ERROR_LOG_KEEP,
  QA_ERROR_LOG_LIMIT,
  type QaLogEntry,
  type QaResultErrors,
  resultErrors,
  toLogEntry,
} from "./qaErrorLog.ts";
import { providedSecretsInOrder, threadProvidedSecretsInOrder } from "./providedSecrets.ts";
import {
  QA_MAX_SCENARIOS_PER_RUN,
  QA_MAX_SCREENSHOT_BYTES,
  qaThreadFolder,
  redactUrlIfSecret,
  resolveVerdict,
  sanitizeConsoleEntries,
  sanitizeNetworkEntries,
  scenarioFileStem,
  scrubber,
  scrubEvidence,
  snapshotErrors,
  stepsFor,
  summarizeErrors,
} from "./qaEvidence.ts";
import * as QaFolders from "./QaFolders.ts";
import { QA_VIDEO_FILE, renderHtmlReport, renderMarkdownReport } from "./qaReport.ts";

/** A replay's comparison with the scenario's baseline, saved beside its other evidence. */
export interface QaReplayVisual {
  readonly baseline: Uint8Array;
  readonly capture: Uint8Array;
  readonly diffPng: Uint8Array | null;
  readonly diffRatio: number | null;
  readonly threshold: number;
}

/** What the browser showed when the agent recorded a verdict. */
export interface QaPageCapture {
  readonly url: string | null;
  readonly title: string | null;
  readonly png: Uint8Array | null;
  readonly consoleEntries: ReadonlyArray<PreviewAutomationConsoleEntry>;
  readonly networkEntries: ReadonlyArray<PreviewAutomationNetworkEntry>;
  readonly actionTimeline: ReadonlyArray<PreviewAutomationActionEvent>;
  /** When the screenshot was taken. */
  readonly capturedAt?: string;
}

export class QaRuns extends Context.Service<
  QaRuns,
  {
    /** Adds one browser action to the report's log of the thread's exploratory run. */
    readonly appendAction: (
      threadId: ThreadId,
      action: Omit<QaActionEntry, "screenshot"> & { readonly png: Uint8Array | null },
    ) => Effect.Effect<void, QaRunError>;
    readonly readActions: (run: QaRun) => Effect.Effect<ReadonlyArray<QaActionEntry>, QaRunError>;
    /**
     * Saves what a run learned into the project's notes and lists the changes in the latest run's
     * report, also after it finished. Threads without a project save nothing.
     */
    readonly learn: (
      threadId: ThreadId,
      learned: ReadonlyArray<QaLearned>,
    ) => Effect.Effect<Pick<QaRunNotes, "changes" | "refused">, QaRunError>;
    /** The project's notes as the agent reads them, for the page it opened; null with none. */
    readonly notesFor: (threadId: ThreadId, pageUrl: string | null) => Effect.Effect<string | null>;
    /** Keeps a value typed through the secure card in memory, so nothing saves it. */
    readonly rememberSecret: (threadId: ThreadId, value: string) => Effect.Effect<void>;
    /** The thread's passwords: those typed in chat and on the secure card since start. */
    readonly secretsFor: (threadId: ThreadId) => Effect.Effect<ReadonlyArray<string>, QaRunError>;
    /** The errors saved beside a result; null when it has none. */
    readonly readErrors: (run: QaRun, scenario: QaScenario) => Effect.Effect<QaResultErrors | null>;
    /** The thread's unfinished run, started now if it has none. */
    readonly ensureRun: (
      threadId: ThreadId,
      input: { readonly site: string | null },
    ) => Effect.Effect<QaRun, QaRunError>;
    readonly openRun: (threadId: ThreadId) => Effect.Effect<QaRun | null, QaRunError>;
    /** Whether the latest exploratory run has a verdict or a browser step yet. */
    readonly hasResults: (threadId: ThreadId) => Effect.Effect<boolean, QaRunError>;
    /**
     * Starts the run a retest records into, leaving earlier runs as they are. An empty latest run
     * is reused (`started` false). Finish a run that has results first.
     */
    readonly startRun: (
      threadId: ThreadId,
    ) => Effect.Effect<{ readonly run: QaRun; readonly started: boolean }, QaRunError>;
    readonly recordEvidence: (
      threadId: ThreadId,
      input: QaEvidenceRecordInput,
      page: QaPageCapture,
      checks?: ReadonlyArray<QaCheck>,
    ) => Effect.Effect<QaScenario, QaRunError>;
    /** Adds one replayable browser step to the thread's exploratory run. */
    readonly appendStep: (
      threadId: ThreadId,
      step: QaReplayStep,
    ) => Effect.Effect<void, QaRunError>;
    readonly readSteps: (run: QaRun) => Effect.Effect<ReadonlyArray<QaReplayStep>, QaRunError>;
    /** Opens a run that replays a suite; fails while the thread has another run open. */
    readonly startRegressionRun: (
      threadId: ThreadId,
      input: {
        readonly suiteId: QaSuiteId;
        readonly site: string | null;
        readonly dataRow: QaDataRow | null;
      },
    ) => Effect.Effect<QaRun, QaRunError>;
    /** Records a replayed scenario's verdict in the open regression run. */
    readonly recordReplayedScenario: (
      threadId: ThreadId,
      input: QaEvidenceRecordInput,
      page: QaPageCapture,
      replay: {
        readonly checks: ReadonlyArray<QaCheck>;
        readonly stepCount: number;
        readonly visual?: QaReplayVisual | undefined;
      },
    ) => Effect.Effect<QaScenario, QaRunError>;
    readonly markRecordingStarted: (
      threadId: ThreadId,
      startedAt: string,
    ) => Effect.Effect<void, QaRunError>;
    /** Moves a finished recording into the open run's evidence folder. */
    readonly attachVideo: (
      threadId: ThreadId,
      input: { readonly sourcePath: string; readonly sizeBytes: number },
    ) => Effect.Effect<void, QaRunError>;
    readonly markVideoUnavailable: (
      threadId: ThreadId,
      reason: string,
    ) => Effect.Effect<void, QaRunError>;
    /** Writes both reports and closes the open run; null when there is none. */
    readonly finishRun: (
      threadId: ThreadId,
      input: {
        readonly projectId: ProjectId | null;
        /** Only an open run of this kind finishes. Default exploratory. */
        readonly kind?: QaRun["kind"];
      },
    ) => Effect.Effect<QaRun | null, QaRunError>;
    readonly list: (threadId: ThreadId) => Effect.Effect<ReadonlyArray<QaRun>, QaRunError>;
    readonly subscribe: (threadId: ThreadId) => Stream.Stream<QaRunsSnapshot, QaRunError>;
    readonly deleteRun: (input: QaRunDeleteInput) => Effect.Effect<QaRunDeleteResult, QaRunError>;
  }
>()("t3/qa/QaRuns") {}

const RunJson = Schema.fromJsonString(QaRun);
const STEPS_FILE = "steps.jsonl";
const decodeStepLine = Schema.decodeUnknownOption(Schema.fromJsonString(QaReplayStep));
const encodeStepLine = Schema.encodeEffect(Schema.fromJsonString(QaReplayStep));
const REPLAY_RUNNING =
  "A regression replay is running in this thread. Wait for it to finish, then test again.";
const decodeRunJson = Schema.decodeUnknownOption(RunJson);
const encodeRunJson = Schema.encodeEffect(RunJson);
const encodeLogJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const ISSUES_DIR = "issues";
/** Lists the files Exploro wrote in an issue folder, so it removes only those. */
const ISSUE_MANIFEST = ".exploro-files.json";
const decodeFileNames = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(Schema.String)),
);
const encodeFileNames = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)));

const failure = (message: string) => (cause: unknown) => new QaRunError({ message, cause });

const issuePaths = (path: Path.Path, runDir: string, index: number) => ({
  githubPath: path.join(runDir, ISSUES_DIR, String(index + 1), "github.md"),
  jiraPath: path.join(runDir, ISSUES_DIR, String(index + 1), "jira.txt"),
  zipPath: path.join(runDir, ISSUES_DIR, `${index + 1}.zip`),
});

/**
 * A stored run as found in `dir`. Every file path is rebuilt from that folder, so a moved folder
 * keeps working and an edited `run.json` cannot point anywhere else.
 */
function locateRun(path: Path.Path, run: QaRun, dir: string, projectId: ProjectId | null): QaRun {
  const evidence = (stored: string) => {
    const name = stored.split(/[\\/]/).at(-1) ?? "";
    return path.join(dir, "evidence", name === ".." || name === "." ? "" : name);
  };
  const optional = (stored: string | null) => (stored === null ? null : evidence(stored));
  return {
    ...run,
    projectId: projectId ?? run.projectId,
    dir,
    video: run.video === null ? null : { ...run.video, path: evidence(run.video.path) },
    reportMarkdownPath: run.reportMarkdownPath === null ? null : path.join(dir, "report.md"),
    reportHtmlPath: run.reportHtmlPath === null ? null : path.join(dir, "report.html"),
    takeovers: run.takeovers.map((takeover) => ({
      ...takeover,
      errorsPath: optional(takeover.errorsPath),
    })),
    scenarios: run.scenarios.map((scenario) => ({
      ...scenario,
      screenshotPath: optional(scenario.screenshotPath),
      consolePath: optional(scenario.consolePath),
      errorsPath: optional(scenario.errorsPath),
      issue: scenario.issue === null ? null : issuePaths(path, dir, scenario.index),
      networkPath: optional(scenario.networkPath),
      visual:
        scenario.visual === null
          ? null
          : {
              ...scenario.visual,
              baselinePath: evidence(scenario.visual.baselinePath),
              capturePath: evidence(scenario.visual.capturePath),
              diffPath: optional(scenario.visual.diffPath),
            },
    })),
  };
}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const folders = yield* QaFolders.QaFolders;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const diagnostics = yield* PreviewDiagnostics.PreviewDiagnostics;
  // Secure-card values, never written to disk, so a restart forgets them.
  const typedSecrets = new Map<ThreadId, Set<string>>();
  // The last number and the line count of each run's error log, read from its file once.
  const errorLogs = new Map<string, { seq: number; lines: number }>();
  // Entries up to here came from a replay, which cleans its own evidence.
  const replayEndedAt = new Map<ThreadId, number>();
  const changes = yield* PubSub.unbounded<ThreadId>();
  const lock = yield* Semaphore.make(1);
  const cache = new Map<ThreadId, ReadonlyArray<QaRun>>();
  // Steps per open run, counted from its file once, so evidence knows where it falls.
  const stepCounts = new Map<string, number>();

  const qaRunsDir = path.join(config.stateDir, "qa-runs");
  const threadDir = (threadId: ThreadId) => path.join(qaRunsDir, qaThreadFolder(threadId));

  const nowIso = Effect.map(Clock.currentTimeMillis, (millis) =>
    DateTime.formatIso(DateTime.makeUnsafe(millis)),
  );
  const platform = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>) =>
    effect.pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
    );

  /** Refuses a run file that a link would send outside the run's project or data folder. */
  const guard = (run: Pick<QaRun, "dir">, target: string) =>
    platform(QaFolders.checkInside(QaFolders.baseOf(path, run.dir), target));

  /** The thread's runs stored in `parent`'s subfolders. */
  const readRuns = Effect.fnUntraced(function* (
    parent: string,
    threadId: ThreadId,
    projectId: ProjectId | null,
  ) {
    const names = yield* fileSystem.readDirectory(parent).pipe(
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.succeed([] as Array<string>),
      ),
    );
    const runs: Array<QaRun> = [];
    // `.partial` is a move still copying.
    for (const name of names.filter((entry) => !entry.endsWith(".partial"))) {
      const dir = path.join(parent, name);
      const manifest = path.join(dir, "run.json");
      const text = yield* guard({ dir }, manifest).pipe(
        Effect.andThen(fileSystem.readFileString(manifest)),
        Effect.orElseSucceed(() => ""),
      );
      const run = decodeRunJson(text);
      if (run._tag === "Some" && run.value.threadId === threadId)
        runs.push(locateRun(path, run.value, dir, projectId));
    }
    return runs;
  });

  const load = Effect.fn("QaRuns.load")(
    function* (threadId: ThreadId) {
      const cached = cache.get(threadId);
      if (cached !== undefined) return cached;
      const project = yield* folders.forThread(threadId);
      const found = [
        ...(project === null
          ? []
          : yield* readRuns(
              path.join(project.root, QaFolders.QA_PROJECT_DIR),
              threadId,
              project.projectId,
            )),
        ...(yield* readRuns(threadDir(threadId), threadId, null)),
      ];
      // A folder copied by hand, or a move cut short, must not list one run twice.
      const runs = [...new Map(found.toReversed().map((run) => [run.runId, run])).values()];
      runs.sort((left, right) => right.startedAt.localeCompare(left.startedAt));
      cache.set(threadId, runs);
      return runs;
    },
    Effect.mapError(failure("Could not read the thread's QA runs.")),
  );

  const secretsFor = (threadId: ThreadId) =>
    threadProvidedSecretsInOrder(threads, threadId).pipe(
      Effect.map((chat) => [...new Set([...chat, ...(typedSecrets.get(threadId) ?? [])])]),
      Effect.mapError(failure("Could not read the test's thread.")),
    );

  /**
   * A run folder's name, without the thread's passwords. A title cut short can hold part of one,
   * so the title is also read for itself. If the chat cannot be read, the title is left out.
   */
  const folderName = (threadId: ThreadId, startedAtMillis: number, title: string) =>
    secretsFor(threadId).pipe(
      Effect.map((secrets) => scrubber([...secrets, ...providedSecretsInOrder([title])])(title)),
      Effect.orElseSucceed(() => ""),
      Effect.map((safeTitle) => QaFolders.runFolderName(startedAtMillis, safeTitle)),
    );

  /** Moves one run out of the data folder into its project; the source goes last. */
  const moveRun = Effect.fnUntraced(function* (source: string) {
    const text = yield* fileSystem
      .readFileString(path.join(source, "run.json"))
      .pipe(Effect.orElseSucceed(() => ""));
    const decoded = decodeRunJson(text);
    if (decoded._tag === "None") return;
    const run = decoded.value;
    const ofThread = yield* folders.forThread(run.threadId);
    const project =
      ofThread ?? (run.projectId === null ? null : yield* folders.forProject(run.projectId));
    if (project === null) return;
    const qaRoot = yield* platform(QaFolders.ensureQaRoot(project.root));
    const moved = (yield* readRuns(qaRoot, run.threadId, project.projectId)).find(
      (candidate) => candidate.runId === run.runId,
    );
    if (moved !== undefined) {
      // An earlier move copied it and stopped before removing the source.
      if (yield* platform(QaFolders.isCopyOf(source, moved.dir)))
        return yield* fileSystem.remove(source, { recursive: true });
      return yield* Effect.logWarning("QA run not moved; its project has another copy", { source });
    }
    const name = yield* folderName(
      run.threadId,
      Date.parse(run.startedAt),
      ofThread?.threadTitle ?? "",
    );
    const taken = yield* fileSystem.exists(path.join(qaRoot, name));
    const target = path.join(qaRoot, taken ? `${name}_${run.runId.slice(-6)}` : name);
    yield* guard({ dir: target }, target);
    if (yield* fileSystem.exists(target))
      return yield* Effect.logWarning("QA run not moved; the folder is taken", { target });
    yield* platform(QaFolders.copyFolder(source, target));
    yield* fileSystem.remove(source, { recursive: true });
  });

  const migrate = Effect.gen(function* () {
    if (!(yield* fileSystem.exists(qaRunsDir))) return;
    for (const thread of yield* fileSystem.readDirectory(qaRunsDir)) {
      const parent = path.join(qaRunsDir, thread);
      for (const name of yield* fileSystem.readDirectory(parent)) {
        const source = path.join(parent, name);
        yield* moveRun(source).pipe(
          Effect.catch((error) => Effect.logWarning("QA run not moved", { error, source })),
        );
      }
    }
  }).pipe(Effect.catch((error) => Effect.logWarning("QA runs not moved", { error })));
  // Holds the lock from the start, so nothing reads the runs mid-move; startup does not wait.
  yield* lock.withPermit(migrate).pipe(Effect.forkScoped({ startImmediately: true }));

  const save = Effect.fn("QaRuns.save")(
    function* (run: QaRun) {
      yield* guard(run, path.join(run.dir, "run.json"));
      yield* guard(run, path.join(run.dir, "evidence"));
      yield* fileSystem.makeDirectory(path.join(run.dir, "evidence"), { recursive: true });
      yield* platform(
        writeFileStringAtomically({
          filePath: path.join(run.dir, "run.json"),
          contents: `${yield* encodeRunJson(run)}\n`,
        }),
      );
      const runs = yield* load(run.threadId);
      cache.set(run.threadId, [run, ...runs.filter((existing) => existing.runId !== run.runId)]);
      yield* PubSub.publish(changes, run.threadId);
      return run;
    },
    Effect.mapError(failure("Could not save the QA run.")),
  );

  const findOpen = (runs: ReadonlyArray<QaRun>) => runs.find((run) => run.finishedAt === null);

  const ensureRunUnlocked = Effect.fnUntraced(function* (threadId: ThreadId, url: string | null) {
    const site = url === null ? null : redactUrlIfSecret(url);
    const open = findOpen(yield* load(threadId));
    if (open?.kind === "regression") return yield* new QaRunError({ message: REPLAY_RUNNING });
    if (open) return open.site === null && site !== null ? yield* save({ ...open, site }) : open;
    // One thread is one test: a follow-up turn continues the run instead of starting another.
    const last = (yield* load(threadId)).find((run) => run.kind === "exploratory");
    if (last) {
      return yield* save({
        ...last,
        site: last.site ?? site,
        finishedAt: null,
        recordingStartedAt: last.video === null ? null : last.recordingStartedAt,
      });
    }
    return yield* createRunUnlocked(threadId, site, {
      kind: "exploratory",
      suiteId: null,
      dataRow: null,
    });
  });

  /** A folder of its own for a new run, in the thread's project when it has one. */
  const claimRunDir = Effect.fnUntraced(function* (
    threadId: ThreadId,
    runId: string,
    startedAtMillis: number,
  ) {
    const inProject = Effect.gen(function* () {
      const project = yield* folders.forThread(threadId);
      if (project === null) return null;
      const qaRoot = yield* platform(QaFolders.ensureQaRoot(project.root));
      const name = yield* folderName(threadId, startedAtMillis, project.threadTitle);
      const taken = yield* fileSystem.exists(path.join(qaRoot, name));
      const dir = path.join(qaRoot, taken ? `${name}_${runId.slice(-6)}` : name);
      yield* fileSystem.makeDirectory(dir);
      return dir;
    }).pipe(
      Effect.catch((error) =>
        Effect.logWarning("QA run saved outside its project", { error }).pipe(Effect.as(null)),
      ),
    );
    const dir = yield* inProject;
    if (dir !== null) return dir;
    const fallback = path.join(threadDir(threadId), runId);
    yield* fileSystem
      .makeDirectory(fallback, { recursive: true })
      .pipe(Effect.mapError(failure("Could not create the QA run folder.")));
    return fallback;
  });

  const createRunUnlocked = Effect.fnUntraced(function* (
    threadId: ThreadId,
    site: string | null,
    origin: Pick<QaRun, "kind" | "suiteId" | "dataRow">,
  ) {
    const startedAt = yield* nowIso;
    const unique = (yield* random.uuidV4()).slice(0, 6);
    const runId = `${startedAt.replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z")}-${unique}`;
    const created: QaRun = {
      runId,
      threadId,
      ...origin,
      projectId: null,
      site,
      startedAt,
      finishedAt: null,
      dir: yield* claimRunDir(threadId, runId, Date.parse(startedAt)),
      scenarios: [],
      notes: null,
      takeovers: [],
      recordingStartedAt: null,
      video: null,
      videoUnavailableReason: null,
      reportMarkdownPath: null,
      reportHtmlPath: null,
    };
    // A replay neither reads nor writes notes.
    return yield* save(
      origin.kind === "exploratory" ? yield* checkNotes(created, "before") : created,
    );
  });

  const updateOpenUnlocked = Effect.fnUntraced(function* (
    threadId: ThreadId,
    update: (run: QaRun) => QaRun,
  ) {
    const open = findOpen(yield* load(threadId));
    if (open) yield* save(update(open));
  });

  const stepsPath = (run: Pick<QaRun, "dir">) => path.join(run.dir, STEPS_FILE);

  const stepCountOf = Effect.fnUntraced(function* (run: QaRun) {
    const known = stepCounts.get(run.runId);
    if (known !== undefined) return known;
    const count = (yield* readStepsOf(run)).length;
    stepCounts.set(run.runId, count);
    return count;
  });

  const readStepsOf = Effect.fnUntraced(
    function* (run: Pick<QaRun, "dir">) {
      yield* platform(QaFolders.checkInside(QaFolders.baseOf(path, run.dir), stepsPath(run)));
      const text = yield* fileSystem.readFileString(stepsPath(run)).pipe(
        Effect.catchIf(
          (error) => error.reason._tag === "NotFound",
          () => Effect.succeed(""),
        ),
      );
      const steps: Array<QaReplayStep> = [];
      for (const line of text.split("\n")) {
        if (line.trim().length === 0) continue;
        const step = decodeStepLine(line);
        // A line cut short by a crash would shift every later scenario's steps; keep its place.
        steps.push(
          step._tag === "Some"
            ? step.value
            : { kind: "unreplayable", action: "unknown", reason: "This step could not be read." },
        );
      }
      return steps;
    },
    Effect.mapError(failure("Could not read the run's browser steps.")),
  );

  const actionLogPath = (run: Pick<QaRun, "dir">) => path.join(run.dir, QA_ACTION_LOG_FILE);

  const readActions = Effect.fnUntraced(
    function* (run: QaRun) {
      yield* guard(run, actionLogPath(run));
      const text = yield* fileSystem.readFileString(actionLogPath(run)).pipe(
        Effect.catchIf(
          (error) => error.reason._tag === "NotFound",
          () => Effect.succeed(""),
        ),
      );
      return text.split("\n").flatMap((line): Array<QaActionEntry> => {
        const entry = decodeActionEntry(line);
        return entry._tag === "Some" ? [entry.value] : [];
      });
    },
    Effect.mapError(failure("Could not read the run's browser actions.")),
  );

  const appendActionUnlocked = Effect.fnUntraced(
    function* (
      threadId: ThreadId,
      action: Omit<QaActionEntry, "screenshot"> & { readonly png: Uint8Array | null },
    ) {
      const open = findOpen(yield* load(threadId));
      if (open?.kind === "regression") return;
      const scrub = scrubber(yield* secretsFor(threadId));
      const run = open ?? (yield* ensureRunUnlocked(threadId, null));
      const logged = yield* readActions(run);
      const keepsPicture =
        action.png !== null &&
        action.png.byteLength <= QA_MAX_SCREENSHOT_BYTES &&
        logged.filter((entry) => entry.screenshot !== null).length < QA_MAX_FAILURE_SCREENSHOTS;
      const screenshot = keepsPicture ? `action-${logged.length + 1}-failed.png` : null;
      const entry: QaActionEntry = {
        timestamp: action.timestamp,
        description: scrub(action.description).slice(0, 1000),
        error: action.error === null ? null : scrub(action.error).slice(0, 500),
        screenshot,
      };
      const evidenceDir = path.join(run.dir, "evidence");
      yield* guard(run, actionLogPath(run));
      yield* fileSystem.makeDirectory(evidenceDir, { recursive: true });
      if (screenshot !== null && action.png !== null) {
        const target = path.join(evidenceDir, screenshot);
        yield* guard(run, target);
        yield* fileSystem.writeFile(target, action.png);
      }
      yield* fileSystem.writeFileString(actionLogPath(run), `${encodeActionEntry(entry)}\n`, {
        flag: "a",
      });
    },
    Effect.mapError(failure("Could not save the browser action.")),
  );

  const errorLogPath = (run: Pick<QaRun, "dir">) => path.join(run.dir, QA_ERROR_LOG_FILE);

  const readErrorLog = Effect.fnUntraced(function* (run: QaRun) {
    yield* guard(run, errorLogPath(run));
    const text = yield* fileSystem.readFileString(errorLogPath(run)).pipe(
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.succeed(""),
      ),
    );
    return text.split("\n").flatMap((line): Array<QaLogEntry> => {
      const entry = decodeLogEntry(line);
      return entry._tag === "Some" ? [entry.value] : [];
    });
  });

  const errorLogState = Effect.fnUntraced(function* (run: QaRun) {
    const known = errorLogs.get(run.runId);
    if (known !== undefined) return known;
    const entries = yield* readErrorLog(run);
    // Numbers continue after a restart, also past a line a crash cut short.
    const state = {
      seq: Math.max(
        0,
        ...entries.map((entry) => entry.seq),
        ...run.scenarios.map((scenario) => scenario.errorSeq),
      ),
      lines: entries.length,
    };
    errorLogs.set(run.runId, state);
    return state;
  });

  /**
   * Writes the thread's waiting browser events to its open run. They wait while it has none,
   * except a takeover's, which belong to the latest run even after it finished.
   */
  const flushErrorsUnlocked = Effect.fnUntraced(
    function* (threadId: ThreadId) {
      const runs = yield* load(threadId);
      const open = findOpen(runs);
      if (open?.kind === "regression") {
        diagnostics.take(threadId);
        return;
      }
      const latest = runs.find((run) => run.kind === "exploratory");
      const takingOver =
        diagnostics.hasTakeover(threadId) ||
        latest?.takeovers.some((takeover) => takeover.endedAt === null) === true;
      const target = open ?? (takingOver ? latest : undefined);
      if (target === undefined) {
        // With no run at all there is nothing a takeover could belong to.
        if (latest === undefined && diagnostics.hasTakeover(threadId)) diagnostics.take(threadId);
        return;
      }
      // Read first: without the passwords nothing may leave the queue for disk.
      const scrub = scrubber(yield* secretsFor(threadId));
      const state = yield* errorLogState(target);
      const waiting = diagnostics.take(threadId);
      // A page's first errors arrive just before its run starts.
      const earliest = Math.max(
        Date.parse(target.startedAt) - 60_000,
        replayEndedAt.get(threadId) ?? Number.NEGATIVE_INFINITY,
      );
      state.seq += waiting.lost;
      let batch: Array<QaLogEntry> = [];
      const write = Effect.suspend(() => {
        if (batch.length === 0) return Effect.void;
        const lines = batch.map((entry) => `${encodeLogEntry(entry)}\n`).join("");
        state.lines += batch.length;
        batch = [];
        return guard(target, errorLogPath(target)).pipe(
          Effect.andThen(fileSystem.makeDirectory(target.dir, { recursive: true })),
          Effect.andThen(fileSystem.writeFileString(errorLogPath(target), lines, { flag: "a" })),
        );
      });
      for (const entry of waiting.entries) {
        if (entry.kind === "takeover") {
          yield* write;
          yield* recordTakeoverUnlocked(threadId, target.runId, entry, state.seq);
          continue;
        }
        if (Date.parse(entry.timestamp) < earliest) continue;
        batch.push(toLogEntry(entry, (state.seq += 1), scrub));
      }
      yield* write;
      if (state.lines <= QA_ERROR_LOG_LIMIT) return;
      const kept = (yield* readErrorLog(target)).slice(-QA_ERROR_LOG_KEEP);
      yield* platform(
        writeFileStringAtomically({
          filePath: errorLogPath(target),
          contents: kept.map((entry) => `${encodeLogEntry(entry)}\n`).join(""),
        }),
      );
      state.lines = kept.length;
    },
    Effect.mapError(failure("Could not save the browser's errors.")),
  );

  const flushErrors = (threadId: ThreadId) =>
    flushErrorsUnlocked(threadId).pipe(
      Effect.catch((error) => Effect.logWarning("QA errors were not saved", { error })),
    );

  const readErrorsFile = (run: QaRun, file: string | null) => {
    if (file === null) return Effect.succeed(null);
    return guard(run, file).pipe(
      Effect.andThen(fileSystem.readFileString(file)),
      Effect.map((text) => {
        const decoded = decodeResultErrors(text);
        return decoded._tag === "Some" ? decoded.value : null;
      }),
      Effect.orElseSucceed(() => null),
    );
  };
  const readErrors = (run: QaRun, scenario: QaScenario) => readErrorsFile(run, scenario.errorsPath);

  /** Marks where a takeover starts or ends, and saves the errors seen during one. */
  const recordTakeoverUnlocked = Effect.fnUntraced(function* (
    threadId: ThreadId,
    runId: string,
    event: { readonly tabId: string; readonly controlled: boolean; readonly timestamp: string },
    seq: number,
  ) {
    const run = (yield* load(threadId)).find((candidate) => candidate.runId === runId);
    if (run === undefined) return;
    const index = run.takeovers.findIndex(
      (takeover) => takeover.tabId === event.tabId && takeover.endedAt === null,
    );
    if (event.controlled === index >= 0) return;
    const evidenceDir = path.join(run.dir, "evidence");
    yield* guard(run, actionLogPath(run));
    yield* fileSystem.makeDirectory(evidenceDir, { recursive: true });
    yield* fileSystem.writeFileString(
      actionLogPath(run),
      `${encodeActionEntry({
        timestamp: event.timestamp,
        description: event.controlled
          ? "The tester took control of the browser. Their clicks and typing are not recorded."
          : "The tester released control of the browser.",
        error: null,
        screenshot: null,
      })}\n`,
      { flag: "a" },
    );
    let takeovers = run.takeovers;
    if (event.controlled) {
      takeovers = [
        ...run.takeovers,
        {
          tabId: event.tabId,
          startedAt: event.timestamp,
          endedAt: null,
          errorsPath: null,
          startSeq: seq,
        },
      ];
    } else {
      const errorsPath = path.join(evidenceDir, `takeover-${index + 1}.errors.json`);
      yield* guard(run, errorsPath);
      const errors = logWindow(yield* readErrorLog(run), run.takeovers[index]!.startSeq, seq);
      yield* fileSystem.writeFileString(errorsPath, `${encodeResultErrors(errors)}\n`);
      takeovers = run.takeovers.map((takeover, position) =>
        position === index ? { ...takeover, endedAt: event.timestamp, errorsPath } : takeover,
      );
    }
    const updated = { ...run, takeovers };
    // A finished run's reports are already written.
    yield* save(
      updated.finishedAt !== null && !event.controlled ? yield* writeReports(updated) : updated,
    );
  });

  // The last notes Exploro wrote, kept outside the project to tell other changes apart.
  const writtenNotesPath = (projectId: ProjectId) =>
    path.join(config.stateDir, "qa-notes", `${qaThreadFolder(projectId as never)}.md`);

  const readText = (file: string) =>
    fileSystem.readFileString(file).pipe(
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.succeed(null),
      ),
    );

  /** The thread's project notes, and whether something else changed them. */
  const readNotes = Effect.fnUntraced(function* (threadId: ThreadId) {
    const project = yield* folders.forThread(threadId);
    if (project === null) return null;
    const file = path.join(project.root, QaFolders.QA_PROJECT_DIR, QA_NOTES_FILE);
    yield* platform(QaFolders.checkInside(project.root, file));
    const text = yield* readText(file);
    const written = yield* readText(writtenNotesPath(project.projectId));
    return { project, file, text, changedOutside: text !== written };
  });

  const noRunNotes: QaRunNotes = {
    submitted: false,
    changes: [],
    refused: [],
    changedOutside: [],
  };
  const noteOutsideChange = (run: QaRun, when: "before" | "during"): QaRun => {
    const notes = run.notes ?? noRunNotes;
    return notes.changedOutside.includes(when)
      ? { ...run, notes }
      : { ...run, notes: { ...notes, changedOutside: [...notes.changedOutside, when] } };
  };

  /** Marks a run whose notes were changed by something else; without a project, nothing. */
  const checkNotes = (run: QaRun, when: "before" | "during") =>
    readNotes(run.threadId).pipe(
      Effect.map((found) =>
        found === null
          ? run
          : found.changedOutside
            ? noteOutsideChange(run, when)
            : { ...run, notes: run.notes ?? noRunNotes },
      ),
      Effect.orElseSucceed(() => run),
    );

  const learnUnlocked = Effect.fnUntraced(
    function* (threadId: ThreadId, learned: ReadonlyArray<QaLearned>) {
      const found = yield* readNotes(threadId);
      if (found === null)
        return {
          changes: [],
          refused:
            learned.length === 0
              ? []
              : ["This thread has no project, so there is nowhere to keep notes."],
        };
      const scrub = scrubber(yield* secretsFor(threadId));
      const run = (yield* load(threadId)).find((candidate) => candidate.kind === "exploratory");
      const observed =
        run?.scenarios.some(
          (scenario) => scenario.verdict === "PASS" || scenario.verdict === "FAIL",
        ) === true;
      const today = (yield* nowIso).slice(0, 10);
      const ids: Array<string> = [];
      for (let count = 0; count < learned.length; count += 1)
        ids.push(`n-${(yield* random.uuidV4()).slice(0, 8)}`);
      const result = applyLearned(parseNotes(found.text ?? ""), learned, {
        today,
        observedRunId: observed ? run.runId : null,
        scenarios: run?.scenarios.map((scenario) => scenario.scenario) ?? [],
        site: run?.site ? qaSiteOrigin(run.site) : null,
        scrub,
        newId: () => ids.shift()!,
      });
      if (result.changes.length > 0) {
        yield* platform(QaFolders.ensureQaRoot(found.project.root));
        yield* platform(QaFolders.checkInside(found.project.root, found.file));
        const contents = renderNotes(result.notes);
        for (const target of [found.file, writtenNotesPath(found.project.projectId)]) {
          yield* fileSystem.makeDirectory(path.dirname(target), { recursive: true });
          yield* platform(writeFileStringAtomically({ filePath: target, contents }));
        }
      }
      if (run !== undefined) {
        // A change made outside Exploro while this run was open must not be hidden by this save.
        const checked =
          found.changedOutside && run.notes?.changedOutside.includes("before") !== true
            ? noteOutsideChange(run, "during")
            : run;
        const previous = checked.notes ?? noRunNotes;
        const updated: QaRun = {
          ...checked,
          notes: {
            ...previous,
            submitted: true,
            changes: [...previous.changes, ...result.changes],
            refused: [...previous.refused, ...result.refused],
          },
        };
        yield* save(updated.finishedAt === null ? updated : yield* writeReports(updated));
      }
      return { changes: result.changes, refused: result.refused };
    },
    Effect.mapError(failure("Could not save the app notes.")),
  );

  const appendStepUnlocked = Effect.fnUntraced(
    function* (threadId: ThreadId, step: QaReplayStep) {
      const open = findOpen(yield* load(threadId));
      if (open?.kind === "regression") return;
      const run = open ?? (yield* ensureRunUnlocked(threadId, null));
      const count = yield* stepCountOf(run);
      yield* guard(run, stepsPath(run));
      yield* fileSystem.makeDirectory(run.dir, { recursive: true });
      yield* fileSystem.writeFileString(stepsPath(run), `${yield* encodeStepLine(step)}\n`, {
        flag: "a",
      });
      stepCounts.set(run.runId, count + 1);
    },
    Effect.mapError(failure("Could not save the browser step.")),
  );

  const recordEvidenceUnlocked = Effect.fnUntraced(function* (
    threadId: ThreadId,
    given: QaEvidenceRecordInput,
    captured: QaPageCapture,
    givenChecks: ReadonlyArray<QaCheck>,
    replayStepCount?: number,
    replayVisual?: QaReplayVisual,
  ) {
    // Without the passwords the evidence could save one, so a failed read saves nothing.
    const secrets = yield* secretsFor(threadId);
    const { input, page, checks } = scrubEvidence(given, captured, givenChecks, secrets);
    const open = findOpen(yield* load(threadId));
    const replaying = replayStepCount !== undefined;
    if (replaying && open?.kind !== "regression")
      return yield* new QaRunError({ message: "The regression run is no longer open." });
    const run = replaying && open ? open : yield* ensureRunUnlocked(threadId, page.url);
    if (run.scenarios.length >= QA_MAX_SCENARIOS_PER_RUN) {
      return yield* new QaRunError({
        message: `A run holds at most ${QA_MAX_SCENARIOS_PER_RUN} scenarios. Finish this run with qa_report_finish first.`,
      });
    }
    const index = run.scenarios.length;
    if (input.supersedes !== undefined) {
      const replaced = run.scenarios[input.supersedes];
      if (replaced === undefined)
        return yield* new QaRunError({
          message: "`supersedes` names no result in this test run.",
        });
      if (replaced.supersededBy !== null)
        return yield* new QaRunError({
          message: `That result was already corrected by result index ${replaced.supersededBy}. Correct that one instead.`,
        });
    }
    const since = run.scenarios.at(-1)?.recordedAt ?? run.startedAt;
    const evidenceDir = path.join(run.dir, "evidence");
    const stem = scenarioFileStem(index, input.scenario);
    const png =
      page.png !== null && page.png.byteLength <= QA_MAX_SCREENSHOT_BYTES ? page.png : null;
    const screenshotPath = png === null ? null : path.join(evidenceDir, `${stem}.png`);
    const consoleEntries = sanitizeConsoleEntries(page.consoleEntries);
    const networkEntries = sanitizeNetworkEntries(page.networkEntries);
    // A replay's capture is already cleaned of the values it typed, so its log is not used.
    if (!replaying) yield* flushErrors(threadId);
    const lastVerdictSeq = Math.max(0, ...run.scenarios.map((scenario) => scenario.errorSeq));
    const errorSeq = replaying
      ? 0
      : (yield* errorLogState(run).pipe(
          Effect.mapError(failure("Could not read the browser's errors.")),
        )).seq;
    const consolePath = path.join(evidenceDir, `${stem}.console.json`);
    const errorsPath = path.join(evidenceDir, `${stem}.errors.json`);
    const networkPath = path.join(evidenceDir, `${stem}.network.json`);
    const visualFile = (kind: string) => path.join(evidenceDir, `${stem}.${kind}.png`);
    const visual: QaVisualResult | null =
      replayVisual === undefined
        ? null
        : {
            diffRatio: replayVisual.diffRatio,
            threshold: replayVisual.threshold,
            baselinePath: visualFile("baseline"),
            capturePath: visualFile("capture"),
            diffPath: replayVisual.diffPng === null ? null : visualFile("diff"),
          };
    const fromSnapshot = () => {
      const found = snapshotErrors(consoleEntries, networkEntries, since);
      return resultErrors(found.console, found.requests, 0);
    };
    // A browser that never reported an error is judged by the tab's own buffers.
    const errors =
      errorSeq === 0
        ? fromSnapshot()
        : logWindow(
            yield* readErrorLog(run).pipe(
              Effect.mapError(failure("Could not read the browser's errors.")),
            ),
            lastVerdictSeq,
            errorSeq,
          );
    yield* Effect.gen(function* () {
      for (const target of [
        screenshotPath,
        visual?.baselinePath,
        visual?.capturePath,
        visual?.diffPath,
        consolePath,
        networkPath,
        errorsPath,
      ]) {
        if (target !== null && target !== undefined) yield* guard(run, target);
      }
      yield* fileSystem.makeDirectory(evidenceDir, { recursive: true });
      if (screenshotPath !== null && png !== null) yield* fileSystem.writeFile(screenshotPath, png);
      if (replayVisual !== undefined && visual !== null) {
        yield* fileSystem.writeFile(visual.baselinePath, replayVisual.baseline);
        yield* fileSystem.writeFile(visual.capturePath, replayVisual.capture);
        if (visual.diffPath !== null && replayVisual.diffPng !== null)
          yield* fileSystem.writeFile(visual.diffPath, replayVisual.diffPng);
      }
      yield* fileSystem.writeFileString(consolePath, yield* encodeLogJson(consoleEntries));
      yield* fileSystem.writeFileString(networkPath, yield* encodeLogJson(networkEntries));
      yield* fileSystem.writeFileString(errorsPath, `${encodeResultErrors(errors)}\n`);
    }).pipe(Effect.mapError(failure("Could not save the scenario's evidence.")));
    const actionCount = (yield* readActions(run)).length;
    const recordedAt = yield* nowIso;
    const { verdict, downgradeReason } = resolveVerdict(input.verdict, screenshotPath !== null);
    const steps = [...stepsFor(input, page.actionTimeline, since)];
    const scenario: QaScenario = {
      index,
      scenario: input.scenario,
      verdict,
      supersededBy: null,
      issue: null,
      ...(downgradeReason === undefined
        ? {}
        : { requestedVerdict: input.verdict, downgradeReason }),
      note: input.note,
      ...(input.expected === undefined ? {} : { expected: input.expected }),
      ...(input.actual === undefined ? {} : { actual: input.actual }),
      ...(input.severity === undefined ? {} : { severity: input.severity }),
      steps,
      stepsSource: replaying
        ? "replay"
        : (input.steps?.length ?? 0) > 0
          ? "agent"
          : steps.length > 0
            ? "browser"
            : null,
      pageUrl: page.url,
      pageTitle: page.title,
      recordedAt,
      // A saved video cannot show a verdict recorded after it.
      videoOffsetMs:
        run.recordingStartedAt === null || run.video !== null
          ? null
          : Math.max(0, Date.parse(recordedAt) - Date.parse(run.recordingStartedAt)),
      screenshotPath,
      screenshotAt: screenshotPath === null ? null : (page.capturedAt ?? recordedAt),
      actionCount,
      consolePath,
      networkPath,
      errorsPath,
      errorSeq,
      ...summarizeErrors(errors),
      checks,
      stepCount: replayStepCount ?? (yield* stepCountOf(run)),
      visual,
    };
    const earlier = run.scenarios.map((candidate) =>
      candidate.index === input.supersedes ? { ...candidate, supersededBy: index } : candidate,
    );
    yield* save({ ...run, scenarios: [...earlier, scenario] });
    return scenario;
  });

  const latestExploratory = Effect.fnUntraced(function* (threadId: ThreadId) {
    return (yield* load(threadId)).find((run) => run.kind === "exploratory") ?? null;
  });

  const hasResultsUnlocked = Effect.fnUntraced(function* (run: QaRun | null) {
    return run !== null && (run.scenarios.length > 0 || (yield* stepCountOf(run)) > 0);
  });

  const startRunUnlocked = Effect.fnUntraced(function* (threadId: ThreadId) {
    if (findOpen(yield* load(threadId))?.kind === "regression")
      return yield* new QaRunError({ message: REPLAY_RUNNING });
    const latest = yield* latestExploratory(threadId);
    if (latest !== null && !(yield* hasResultsUnlocked(latest)))
      return { run: yield* ensureRunUnlocked(threadId, null), started: false };
    if (latest !== null && latest.finishedAt === null)
      return yield* new QaRunError({ message: "Finish the open test run first." });
    return {
      run: yield* createRunUnlocked(threadId, null, {
        kind: "exploratory",
        suiteId: null,
        dataRow: null,
      }),
      started: true,
    };
  });

  const attachVideoUnlocked = Effect.fnUntraced(
    function* (
      threadId: ThreadId,
      input: { readonly sourcePath: string; readonly sizeBytes: number },
    ) {
      const open = findOpen(yield* load(threadId));
      // A continued run keeps its first recording.
      if (!open || open.video !== null) {
        yield* fileSystem.remove(input.sourcePath).pipe(Effect.ignore);
        return;
      }
      const target = path.join(open.dir, "evidence", QA_VIDEO_FILE);
      yield* guard(open, target);
      yield* fileSystem.makeDirectory(path.dirname(target), { recursive: true });
      // A rename fails across devices, so fall back to copying.
      yield* fileSystem
        .rename(input.sourcePath, target)
        .pipe(
          Effect.catch(() =>
            fileSystem
              .copyFile(input.sourcePath, target)
              .pipe(Effect.andThen(fileSystem.remove(input.sourcePath).pipe(Effect.ignore))),
          ),
        );
      yield* save({
        ...open,
        video: { path: target, sizeBytes: input.sizeBytes },
        videoUnavailableReason: null,
      });
    },
    Effect.mapError(failure("Could not save the run's video.")),
  );

  const finishRunUnlocked = Effect.fnUntraced(function* (
    threadId: ThreadId,
    projectId: ProjectId | null,
    kind: QaRun["kind"] = "exploratory",
  ) {
    if (kind === "exploratory") yield* flushErrors(threadId);
    const open = findOpen(yield* load(threadId));
    if (!open || open.kind !== kind) return null;
    if (kind === "regression") {
      diagnostics.take(threadId);
      replayEndedAt.set(threadId, yield* Clock.currentTimeMillis);
    }
    stepCounts.delete(open.runId);
    const finishedAt = yield* nowIso;
    const reportMarkdownPath = path.join(open.dir, "report.md");
    const reportHtmlPath = path.join(open.dir, "report.html");
    const finished: QaRun = {
      ...(kind === "exploratory" ? yield* checkNotes(open, "during") : open),
      projectId,
      finishedAt,
      videoUnavailableReason:
        open.video === null
          ? (open.videoUnavailableReason ?? "No recording was made during this run.")
          : null,
      reportMarkdownPath,
      reportHtmlPath,
    };
    return yield* save(yield* writeReports(finished));
  });

  /** Replaces what Exploro wrote in one issue folder, and the ZIP beside it. */
  const writeIssueFiles = Effect.fnUntraced(function* (
    run: QaRun,
    index: number,
    files: ReadonlyArray<{ readonly name: string; readonly bytes: Uint8Array }>,
  ) {
    const paths = issuePaths(path, run.dir, index);
    const folder = path.dirname(paths.githubPath);
    const manifest = path.join(folder, ISSUE_MANIFEST);
    yield* guard(run, folder);
    yield* guard(run, manifest);
    yield* guard(run, paths.zipPath);
    yield* fileSystem.makeDirectory(folder, { recursive: true });
    const previous = decodeFileNames(
      yield* fileSystem.readFileString(manifest).pipe(Effect.orElseSucceed(() => "")),
    );
    for (const name of previous._tag === "Some" ? previous.value : []) {
      const target = path.join(folder, path.basename(name));
      yield* guard(run, target);
      yield* fileSystem.remove(target, { force: true });
    }
    yield* fileSystem.writeFileString(manifest, encodeFileNames(files.map((file) => file.name)));
    for (const file of files) {
      const target = path.join(folder, file.name);
      yield* guard(run, target);
      yield* fileSystem.writeFile(target, file.bytes);
    }
    yield* fileSystem.writeFile(paths.zipPath, zipStore(files));
    return paths;
  });

  /**
   * Writes a bundle for each failure that still counts. A bundle whose failure was corrected
   * becomes a note naming the correction, so old links explain themselves.
   */
  const writeBundles = Effect.fnUntraced(function* (
    run: QaRun,
    actions: ReadonlyArray<QaActionEntry>,
    errorsByResult: ReadonlyMap<number, QaResultErrors>,
  ) {
    const text = (value: string) => new TextEncoder().encode(value);
    const scenarios: Array<QaScenario> = [];
    for (const scenario of run.scenarios) {
      const failing = scenario.verdict === "FAIL" && scenario.supersededBy === null;
      if (!failing) {
        if (scenario.issue === null) {
          scenarios.push(scenario);
          continue;
        }
        const replacement =
          scenario.supersededBy === null ? null : run.scenarios[scenario.supersededBy];
        const note = `Corrected by result ${(scenario.supersededBy ?? 0) + 1}${
          replacement ? ` (${replacement.verdict}): ${replacement.scenario}` : ""
        }.\nThis failure no longer stands. The run's report has both results.\n`;
        const issue = yield* writeIssueFiles(run, scenario.index, [
          { name: "github.md", bytes: text(note) },
          { name: "jira.txt", bytes: text(note) },
        ]);
        scenarios.push({ ...scenario, issue });
        continue;
      }
      const upToResult = actions.slice(0, scenario.actionCount);
      const sources = [
        ...(scenario.screenshotPath === null
          ? []
          : [{ name: "screenshot.png", file: scenario.screenshotPath }]),
        ...upToResult.flatMap((action) =>
          action.screenshot === null
            ? []
            : [
                {
                  name: path.basename(action.screenshot),
                  file: path.join(run.dir, "evidence", path.basename(action.screenshot)),
                },
              ],
        ),
        ...(scenario.errorsPath === null
          ? []
          : [{ name: "errors.json", file: scenario.errorsPath }]),
        ...run.takeovers.flatMap((takeover, position) =>
          takeover.errorsPath === null
            ? []
            : [{ name: `takeover-${position + 1}.errors.json`, file: takeover.errorsPath }],
        ),
      ];
      const attached: Array<{ readonly name: string; readonly bytes: Uint8Array }> = [];
      for (const source of sources) {
        const bytes = yield* guard(run, source.file).pipe(
          Effect.andThen(fileSystem.readFile(source.file)),
          Effect.orElseSucceed(() => null),
        );
        if (bytes !== null) attached.push({ name: source.name, bytes });
      }
      const steps = {
        name: "steps.md",
        bytes: text(
          `# Every recorded browser action up to this result\n\n${allSteps(upToResult).join("\n")}\n`,
        ),
      };
      const issueInput: QaIssue = {
        run,
        scenario,
        actions: upToResult,
        errors: errorsByResult.get(scenario.index) ?? null,
        attachments: [steps.name, ...attached.map((file) => file.name)],
      };
      const issue = yield* writeIssueFiles(run, scenario.index, [
        { name: "github.md", bytes: text(renderGithubIssue(issueInput)) },
        { name: "jira.txt", bytes: text(renderJiraIssue(issueInput)) },
        steps,
        ...attached,
      ]);
      scenarios.push({ ...scenario, issue });
    }
    return { ...run, scenarios };
  });

  const writeReports = Effect.fnUntraced(function* (finished: QaRun) {
    const reportMarkdownPath = path.join(finished.dir, "report.md");
    const reportHtmlPath = path.join(finished.dir, "report.html");
    const takeoverErrors: Array<QaResultErrors | null> = [];
    for (const takeover of finished.takeovers)
      takeoverErrors.push(yield* readErrorsFile(finished, takeover.errorsPath));
    const actions = yield* readActions(finished).pipe(Effect.orElseSucceed(() => []));
    const screenshots = new Map<string, string>();
    for (const action of actions) {
      if (action.screenshot === null) continue;
      const file = path.join(finished.dir, "evidence", path.basename(action.screenshot));
      const bytes = yield* guard(finished, file).pipe(
        Effect.andThen(fileSystem.readFile(file)),
        Effect.orElseSucceed(() => null),
      );
      if (bytes !== null) screenshots.set(action.screenshot, Buffer.from(bytes).toString("base64"));
    }
    const errorsByResult = new Map<number, QaResultErrors>();
    for (const scenario of finished.scenarios) {
      const errors = yield* readErrors(finished, scenario);
      if (errors !== null) errorsByResult.set(scenario.index, errors);
      const images = [
        scenario.screenshotPath,
        scenario.visual?.baselinePath,
        scenario.visual?.capturePath,
        scenario.visual?.diffPath,
      ];
      for (const image of images) {
        if (image === null || image === undefined) continue;
        const bytes = yield* guard(finished, image).pipe(
          Effect.andThen(fileSystem.readFile(image)),
          Effect.orElseSucceed(() => null),
        );
        if (bytes !== null) screenshots.set(image, Buffer.from(bytes).toString("base64"));
      }
    }
    yield* guard(finished, reportMarkdownPath).pipe(
      Effect.andThen(guard(finished, reportHtmlPath)),
      Effect.andThen(
        fileSystem.writeFileString(
          reportMarkdownPath,
          renderMarkdownReport(
            finished,
            (index) => errorsByResult.get(index) ?? null,
            actions,
            takeoverErrors,
          ),
        ),
      ),
      Effect.andThen(
        fileSystem.writeFileString(
          reportHtmlPath,
          renderHtmlReport(
            finished,
            (screenshotPath) => screenshots.get(screenshotPath) ?? null,
            (index) => errorsByResult.get(index) ?? null,
            actions,
            takeoverErrors,
          ),
        ),
      ),
      Effect.mapError(failure("Could not write the QA report.")),
    );
    // A bundle that cannot be written must not lose the report or leave the run open.
    return yield* writeBundles(finished, actions, errorsByResult).pipe(
      Effect.catch((error) =>
        Effect.logWarning("QA issue bundles were not written", { error }).pipe(Effect.as(finished)),
      ),
    );
  });

  const deleteRunUnlocked = Effect.fnUntraced(function* (input: QaRunDeleteInput) {
    const runs = yield* load(input.threadId);
    const run = runs.find((candidate) => candidate.runId === input.runId);
    if (!run) return yield* new QaRunError({ message: "That QA run no longer exists." });
    yield* guard(run, run.dir).pipe(
      Effect.andThen(fileSystem.remove(run.dir, { recursive: true, force: true })),
      Effect.mapError(failure("Could not delete the QA run.")),
    );
    cache.set(
      input.threadId,
      runs.filter((candidate) => candidate.runId !== input.runId),
    );
    yield* PubSub.publish(changes, input.threadId);
    return { runId: input.runId };
  });

  // The helpers above run under these methods' spans and the lock they take.
  const list = Effect.fn("QaRuns.list")(function* (threadId: ThreadId) {
    return yield* lock.withPermit(load(threadId));
  });

  // Saves errors as they arrive, so a crash or a closed tab loses little.
  const arrivals = yield* diagnostics.arrivals;
  yield* PubSub.take(arrivals).pipe(
    Effect.flatMap((threadId) => lock.withPermit(flushErrors(threadId))),
    Effect.forever,
    Effect.forkScoped,
  );

  return QaRuns.of({
    appendAction: Effect.fn("QaRuns.appendAction")(function* (threadId, action) {
      yield* lock.withPermit(
        appendActionUnlocked(threadId, action).pipe(Effect.tap(() => flushErrors(threadId))),
      );
    }),
    readActions: Effect.fn("QaRuns.readActions")(function* (run) {
      return yield* readActions(run);
    }),
    learn: Effect.fn("QaRuns.learn")(function* (threadId, learned) {
      return yield* lock.withPermit(learnUnlocked(threadId, learned));
    }),
    notesFor: Effect.fn("QaRuns.notesFor")(function* (threadId, pageUrl) {
      return yield* lock.withPermit(
        Effect.gen(function* () {
          const found = yield* readNotes(threadId);
          if (found === null || found.text === null) return null;
          const secrets = yield* secretsFor(threadId);
          return deliveredNotes(
            parseNotes(found.text),
            pageUrl === null ? null : qaSiteOrigin(pageUrl),
            scrubber(secrets),
          );
        }).pipe(
          Effect.catch((error) =>
            Effect.logWarning("QA app notes were not delivered", { error }).pipe(Effect.as(null)),
          ),
        ),
      );
    }),
    rememberSecret: Effect.fn("QaRuns.rememberSecret")(function (threadId, value) {
      return Effect.sync(() => {
        typedSecrets.set(threadId, (typedSecrets.get(threadId) ?? new Set()).add(value));
      });
    }),
    secretsFor: Effect.fn("QaRuns.secretsFor")(function* (threadId) {
      return yield* secretsFor(threadId);
    }),
    readErrors: Effect.fn("QaRuns.readErrors")(function* (run, scenario) {
      return yield* readErrors(run, scenario);
    }),
    ensureRun: Effect.fn("QaRuns.ensureRun")(function* (threadId, input) {
      return yield* lock.withPermit(
        ensureRunUnlocked(threadId, input.site).pipe(Effect.tap(() => flushErrors(threadId))),
      );
    }),
    openRun: Effect.fn("QaRuns.openRun")(function* (threadId) {
      return findOpen(yield* lock.withPermit(load(threadId))) ?? null;
    }),
    hasResults: Effect.fn("QaRuns.hasResults")(function* (threadId) {
      return yield* lock.withPermit(
        Effect.flatMap(latestExploratory(threadId), hasResultsUnlocked),
      );
    }),
    startRun: Effect.fn("QaRuns.startRun")(function* (threadId) {
      return yield* lock.withPermit(startRunUnlocked(threadId));
    }),
    recordEvidence: Effect.fn("QaRuns.recordEvidence")(function* (
      threadId,
      input,
      page,
      checks = [],
    ) {
      return yield* lock.withPermit(recordEvidenceUnlocked(threadId, input, page, checks));
    }),
    appendStep: Effect.fn("QaRuns.appendStep")(function* (threadId, step) {
      yield* lock.withPermit(appendStepUnlocked(threadId, step));
    }),
    readSteps: Effect.fn("QaRuns.readSteps")(function* (run) {
      return yield* readStepsOf(run);
    }),
    startRegressionRun: Effect.fn("QaRuns.startRegressionRun")(function* (threadId, input) {
      return yield* lock.withPermit(
        Effect.gen(function* () {
          const open = findOpen(yield* load(threadId));
          if (open)
            return yield* new QaRunError({
              message:
                open.kind === "regression"
                  ? REPLAY_RUNNING
                  : "This thread has a test run in progress. Wait for it to finish.",
            });
          return yield* createRunUnlocked(threadId, input.site, {
            kind: "regression",
            suiteId: input.suiteId,
            dataRow: input.dataRow,
          });
        }),
      );
    }),
    recordReplayedScenario: Effect.fn("QaRuns.recordReplayedScenario")(
      function* (threadId, input, page, replay) {
        return yield* lock.withPermit(
          recordEvidenceUnlocked(
            threadId,
            input,
            page,
            replay.checks,
            replay.stepCount,
            replay.visual,
          ),
        );
      },
    ),
    markRecordingStarted: Effect.fn("QaRuns.markRecordingStarted")(function* (threadId, startedAt) {
      yield* lock.withPermit(
        updateOpenUnlocked(threadId, (run) => ({
          ...run,
          recordingStartedAt: run.recordingStartedAt ?? startedAt,
        })),
      );
    }),
    attachVideo: Effect.fn("QaRuns.attachVideo")(function* (threadId, input) {
      yield* lock.withPermit(attachVideoUnlocked(threadId, input));
    }),
    markVideoUnavailable: Effect.fn("QaRuns.markVideoUnavailable")(function* (threadId, reason) {
      yield* lock.withPermit(
        updateOpenUnlocked(threadId, (run) =>
          run.video === null ? { ...run, videoUnavailableReason: reason } : run,
        ),
      );
    }),
    finishRun: Effect.fn("QaRuns.finishRun")(function* (threadId, input) {
      return yield* lock.withPermit(finishRunUnlocked(threadId, input.projectId, input.kind));
    }),
    list,
    subscribe: (threadId) =>
      Stream.unwrap(
        Effect.gen(function* () {
          // Subscribe before reading so a change in between is not lost.
          const subscription = yield* PubSub.subscribe(changes);
          const snapshot = Effect.map(list(threadId), (runs) => ({ runs }));
          return Stream.concat(
            Stream.fromEffect(snapshot),
            Stream.fromSubscription(subscription).pipe(
              Stream.filter((changed) => changed === threadId),
              Stream.mapEffect(() => snapshot),
            ),
          );
        }),
      ),
    deleteRun: Effect.fn("QaRuns.deleteRun")(function* (input) {
      return yield* lock.withPermit(deleteRunUnlocked(input));
    }),
  });
});

export const layer = Layer.effect(QaRuns, make);
