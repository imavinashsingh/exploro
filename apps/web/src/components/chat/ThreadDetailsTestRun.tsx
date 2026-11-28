import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type QaRun,
  type ThreadId,
} from "@t3tools/contracts";
import {
  ChevronRightIcon,
  ClipboardCheckIcon,
  FileTextIcon,
  FolderOpenIcon,
  HistoryIcon,
  MoreHorizontalIcon,
  RepeatIcon,
  Trash2Icon,
} from "lucide-react";
import { T, Var, useGT } from "gt-react";
import { useState } from "react";

import { cn } from "../../lib/utils";
import { useRightPanelStore } from "../../rightPanelStore";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope } from "../../state/session";
import { shellEnvironment } from "../../state/shell";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { selectedScenario } from "../evidence/evidencePanel.logic";
import { useEvidenceSelectionStore } from "../evidence/evidenceSelectionStore";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import { useSaveRunAsRegression } from "./ThreadDetailsRegression";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import {
  THREAD_DETAILS_PANEL_ICON_CLASS,
  THREAD_DETAILS_PANEL_LOCKED_ROW_CLASS,
  THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS,
} from "./threadDetailsPanelStyles";
import {
  runStartedLabel,
  VERDICT_BADGE_VARIANT,
  verdictSummary,
} from "./threadDetailsTestRun.logic";

interface ThreadDetailsTestRunProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}

const reportFailure = (title: string, error: unknown) =>
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title,
      description: error instanceof Error ? error.message : String(error),
    }),
  );

export function VerdictSummary(props: { readonly run: QaRun }) {
  const summary = verdictSummary(props.run);
  if (summary.length === 0)
    return (
      <span className="text-muted-foreground">
        <T>No verdicts yet</T>
      </span>
    );
  return (
    <span className="flex flex-wrap gap-1">
      {summary.map(({ verdict, count }) => (
        <Badge key={verdict} size="sm" variant={VERDICT_BADGE_VARIANT[verdict]}>
          {verdict} {count}
        </Badge>
      ))}
    </span>
  );
}

/** The run's verdicts, with the reports and earlier runs of this thread. */
export function ThreadDetailsTestRun(props: ThreadDetailsTestRunProps) {
  const gt = useGT();
  const threadRef = scopeThreadRef(props.environmentId, props.threadId);
  const runsQuery = useEnvironmentQuery(
    serverEnvironment.qaRunsLive({
      environmentId: props.environmentId,
      input: { threadId: props.threadId },
    }),
  );
  const config = useAtomValue(serverEnvironment.configValueAtom(props.environmentId));
  const canDelete = useAtomValue(serverEnvironment.deleteQaRun.permissionAtom(props.environmentId));
  const deleteRun = useAtomCommand(serverEnvironment.deleteQaRun, { label: "delete QA run" });
  const openInEditor = useAtomCommand(shellEnvironment.openInEditor, { reportFailure: false });
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<QaRun | null>(null);

  const runs = runsQuery.data?.runs ?? [];
  const run = runs.find((candidate) => candidate.runId === selectedRunId) ?? runs[0] ?? null;
  const earlierRuns = runs.filter((candidate) => candidate.runId !== run?.runId);
  const canOpenFolder = config?.availableEditors.includes("file-manager") === true;
  const bugs = run?.scenarios.filter((scenario) => scenario.verdict === "FAIL") ?? [];

  // Only a click opens the Evidence tab; recording a verdict never does.
  const openEvidence = (runId: string, index: number | null) => {
    const scenario =
      index ??
      selectedScenario(
        runs.filter((candidate) => candidate.runId === runId),
        null,
      )?.scenario.index;
    if (scenario !== undefined) {
      useEvidenceSelectionStore
        .getState()
        .select(scopedThreadKey(threadRef), { runId, index: scenario });
    }
    useRightPanelStore.getState().open(threadRef, "evidence");
  };

  const openFolder = async (dir: string) => {
    if (!readEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope)) return;
    const result = await openInEditor({
      environmentId: props.environmentId,
      input: { cwd: dir, editor: "file-manager" },
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      reportFailure(gt("Could not open the evidence folder"), squashAtomCommandFailure(result));
    }
  };

  const removeRun = async (target: QaRun) => {
    setConfirmDelete(null);
    const result = await deleteRun({
      environmentId: props.environmentId,
      input: { threadId: props.threadId, runId: target.runId },
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      reportFailure(gt("Could not delete the run"), squashAtomCommandFailure(result));
    } else if (target.runId === selectedRunId) {
      setSelectedRunId(null);
    }
  };

  const reportPath = run?.reportHtmlPath ?? run?.reportMarkdownPath ?? null;
  const saveAsRegression = useSaveRunAsRegression(props.environmentId, props.threadId, run);

  return (
    <ThreadDetailsSection
      headingId="thread-details-test-run-heading"
      title={gt("Test run")}
      data-thread-test-run-panel
    >
      <div className="flex flex-col">
        {run === null ? (
          <div className={cn(THREAD_DETAILS_PANEL_LOCKED_ROW_CLASS, "flex items-center")}>
            <ClipboardCheckIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} aria-hidden />
            <span className="truncate text-muted-foreground">
              {runsQuery.error ?? gt("No verdicts yet")}
            </span>
          </div>
        ) : (
          <>
            <div
              className={cn(
                "flex min-h-8 flex-wrap items-center gap-x-2 gap-y-1 py-1 text-xs",
                THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS,
              )}
            >
              <VerdictSummary run={run} />
              {run.kind === "regression" ? (
                <Badge size="sm" variant="outline">
                  <T>Regression</T>
                </Badge>
              ) : null}
              {run.dataRow === null ? null : (
                <>
                  <Badge size="sm" variant="outline">
                    <T>
                      Row <Var>{run.dataRow.index + 1}</Var>
                    </T>
                  </Badge>
                  <span className="min-w-0 truncate text-2xs text-muted-foreground">
                    {Object.entries(run.dataRow.values)
                      .map(([name, value]) => `${name}=${value}`)
                      .join(", ")}
                  </span>
                </>
              )}
              <span className="text-2xs text-muted-foreground">
                {run.finishedAt === null
                  ? gt("Running", { $context: "test run status" })
                  : runStartedLabel(run)}
              </span>
            </div>

            {run.scenarios.map((scenario) => (
              <ThreadDetailsControl
                key={scenario.index}
                size="sm"
                variant="ghost"
                part="row"
                multiline
                onClick={() => openEvidence(run.runId, scenario.index)}
              >
                <ChevronRightIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
                <span className="min-w-0 flex-1 truncate">{scenario.scenario}</span>
                <span className="shrink-0">
                  <Badge size="sm" variant={VERDICT_BADGE_VARIANT[scenario.verdict]}>
                    {scenario.verdict}
                  </Badge>
                </span>
              </ThreadDetailsControl>
            ))}

            {bugs.length > 0 ? (
              <div className={cn("pt-1.5 text-xs", THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS)}>
                <div className="mb-0.5 text-2xs font-medium text-muted-foreground">
                  <T>
                    Bugs (<Var>{bugs.length}</Var>)
                  </T>
                </div>
                <ul className="m-0 list-none p-0">
                  {bugs.map((bug) => (
                    <li key={bug.index}>
                      <button
                        type="button"
                        className="w-full truncate py-0.5 text-start text-foreground/85 hover:underline"
                        onClick={() => openEvidence(run.runId, bug.index)}
                      >
                        {bug.severity ? `[${bug.severity}] ` : ""}
                        {bug.scenario}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {run.video === null && run.videoUnavailableReason ? (
              <p
                className={cn(
                  "m-0 py-1 text-2xs text-muted-foreground",
                  THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS,
                )}
              >
                <T>
                  Video unavailable: <Var>{run.videoUnavailableReason}</Var>
                </T>
              </p>
            ) : null}

            <div className="flex flex-wrap items-center gap-1 px-1.5 pt-1">
              <ThreadDetailsControl
                size="xs"
                variant="ghost"
                part="meta"
                onClick={() => openEvidence(run.runId, null)}
              >
                <ClipboardCheckIcon aria-hidden />
                <T>Open evidence</T>
              </ThreadDetailsControl>
              {reportPath ? (
                <ThreadDetailsControl
                  size="xs"
                  variant="ghost"
                  part="meta"
                  onClick={() => useRightPanelStore.getState().openFile(threadRef, reportPath)}
                >
                  <FileTextIcon aria-hidden />
                  <T>Report</T>
                </ThreadDetailsControl>
              ) : null}
              <Menu>
                <MenuTrigger
                  render={
                    <ThreadDetailsControl
                      size="xs"
                      variant="ghost"
                      part="meta"
                      aria-label={gt("More actions for this run")}
                    />
                  }
                >
                  <MoreHorizontalIcon aria-hidden />
                </MenuTrigger>
                <MenuPopup align="start" side="bottom" sideOffset={4}>
                  {saveAsRegression === null ? null : (
                    <MenuItem onClick={() => void saveAsRegression()}>
                      <RepeatIcon className="size-3.5" />
                      <T>Save as regression</T>
                    </MenuItem>
                  )}
                  {run.reportHtmlPath && run.reportMarkdownPath ? (
                    <MenuItem
                      onClick={() =>
                        useRightPanelStore.getState().openFile(threadRef, run.reportMarkdownPath!)
                      }
                    >
                      <FileTextIcon className="size-3.5" />
                      report.md
                    </MenuItem>
                  ) : null}
                  {canOpenFolder ? (
                    <MenuItem onClick={() => void openFolder(run.dir)}>
                      <FolderOpenIcon className="size-3.5" />
                      <T>Evidence folder</T>
                    </MenuItem>
                  ) : null}
                  {canDelete ? (
                    <MenuItem variant="destructive" onClick={() => setConfirmDelete(run)}>
                      <Trash2Icon className="size-3.5" />
                      <T>Delete</T>
                    </MenuItem>
                  ) : null}
                </MenuPopup>
              </Menu>
            </div>

            {earlierRuns.length > 0 ? (
              <>
                <ThreadDetailsControl
                  size="sm"
                  variant="ghost"
                  part="row"
                  aria-expanded={showHistory}
                  onClick={() => setShowHistory(!showHistory)}
                >
                  <HistoryIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
                  <span className="flex-1 truncate">
                    <T>
                      Earlier runs (<Var>{earlierRuns.length}</Var>)
                    </T>
                  </span>
                </ThreadDetailsControl>
                {showHistory
                  ? earlierRuns.map((earlier) => (
                      <ThreadDetailsControl
                        key={earlier.runId}
                        size="sm"
                        variant="ghost"
                        part="row"
                        multiline
                        onClick={() => {
                          setSelectedRunId(earlier.runId);
                        }}
                      >
                        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                          <span className="truncate text-xs">{runStartedLabel(earlier)}</span>
                          <VerdictSummary run={earlier} />
                        </span>
                      </ThreadDetailsControl>
                    ))
                  : null}
              </>
            ) : null}
          </>
        )}
      </div>

      <AlertDialog
        open={confirmDelete !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmDelete(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>Delete this run's evidence?</T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>
                Its screenshots, video, logs and reports are removed from disk. This cannot be
                undone.
              </T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              variant="destructive"
              onClick={() => confirmDelete && void removeRun(confirmDelete)}
            >
              <T>Delete</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </ThreadDetailsSection>
  );
}
