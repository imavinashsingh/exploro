import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope, type ScopedThreadRef } from "@t3tools/contracts";
import { T, Var, useGT } from "gt-react";
import { ChevronDownIcon, ChevronRightIcon, FolderOpenIcon, TriangleAlertIcon } from "lucide-react";

import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope } from "../../state/session";
import { shellEnvironment } from "../../state/shell";
import { useAtomCommand } from "../../state/use-atom-command";
import { ThreadDetailsBugReport } from "../chat/ThreadDetailsBugReport";
import { VerdictSummary } from "../chat/ThreadDetailsTestRun";
import { runStartedLabel, VERDICT_BADGE_VARIANT } from "../chat/threadDetailsTestRun.logic";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { evidenceEntries, passedWithErrors, selectedScenario } from "./evidencePanel.logic";
import { useEvidenceSelectionStore } from "./evidenceSelectionStore";
import { ScenarioEvidence } from "./ScenarioEvidence";

/** A thread's test runs as attempts, with the selected scenario's proof below them. */
export function EvidencePanel(props: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const { environmentId, threadId } = props.threadRef;
  const threadKey = scopedThreadKey(props.threadRef);
  const runsQuery = useEnvironmentQuery(
    serverEnvironment.qaRunsLive({ environmentId, input: { threadId } }),
  );
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const openInEditor = useAtomCommand(shellEnvironment.openInEditor, { reportFailure: false });
  const selection = useEvidenceSelectionStore((state) => state.byThreadKey[threadKey] ?? null);
  const select = useEvidenceSelectionStore((state) => state.select);
  const openRuns = useEvidenceSelectionStore((state) => state.openRunsByThreadKey[threadKey]);
  const setRunOpen = useEvidenceSelectionStore((state) => state.setRunOpen);

  const runs = runsQuery.data?.runs ?? [];
  const selected = selectedScenario(runs, selection);
  // The latest attempt and the selected one start open.
  const isOpen = (runId: string) =>
    openRuns?.[runId] ?? (runId === runs[0]?.runId || runId === selected?.run.runId);
  // The proof belongs to its attempt, so it hides when that attempt is closed.
  const shown = selected && isOpen(selected.run.runId) ? selected : null;

  if (runs.length === 0) {
    return (
      <div className="flex flex-1 items-center justify-center p-6 text-center text-sm text-muted-foreground">
        {runsQuery.error ??
          (runsQuery.data === null ? (
            <T>Loading test results…</T>
          ) : (
            <T>No test results yet. Results appear here as the agent records them.</T>
          ))}
      </div>
    );
  }

  const openFolder = async (dir: string) => {
    if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) return;
    const result = await openInEditor({
      environmentId,
      input: { cwd: dir, editor: "file-manager" },
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("Could not open the evidence folder"),
          description: error instanceof Error ? error.message : String(error),
        }),
      );
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-evidence-panel>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <ul className="m-0 list-none border-b p-2">
          {evidenceEntries(runs).map(({ run, attempt }) => {
            const open = isOpen(run.runId);
            return (
              <li key={run.runId}>
                <button
                  type="button"
                  className="flex w-full flex-wrap items-center gap-x-2 gap-y-1 rounded-md px-1.5 py-1 text-start text-xs hover:bg-accent/60"
                  aria-expanded={open}
                  onClick={() => setRunOpen(threadKey, run.runId, !open)}
                >
                  {open ? (
                    <ChevronDownIcon aria-hidden className="size-3.5" />
                  ) : (
                    <ChevronRightIcon aria-hidden className="size-3.5" />
                  )}
                  <span className="font-medium">
                    {attempt === null ? (
                      <T>Regression replay</T>
                    ) : (
                      <T>
                        Attempt <Var>{attempt}</Var>
                      </T>
                    )}
                  </span>
                  <VerdictSummary run={run} />
                  <span className="text-2xs text-muted-foreground">
                    {run.finishedAt === null
                      ? gt("Running", { $context: "test run status" })
                      : runStartedLabel(run)}
                  </span>
                </button>
                {open ? (
                  <ul className="m-0 list-none ps-5">
                    {run.scenarios.map((scenario) => {
                      const current =
                        selected?.run.runId === run.runId &&
                        selected.scenario.index === scenario.index;
                      return (
                        <li key={scenario.index}>
                          <button
                            type="button"
                            className={
                              current
                                ? "flex w-full items-center gap-2 rounded-md bg-accent px-1.5 py-1 text-start text-xs font-medium"
                                : "flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-start text-xs hover:bg-accent/60"
                            }
                            aria-current={current ? "true" : undefined}
                            onClick={() =>
                              select(threadKey, { runId: run.runId, index: scenario.index })
                            }
                          >
                            <span className="min-w-0 flex-1 truncate">{scenario.scenario}</span>
                            {passedWithErrors(scenario) ? (
                              <span className="flex shrink-0 items-center gap-1 text-2xs text-warning-foreground">
                                <TriangleAlertIcon aria-hidden className="size-3" />
                                <T>Has errors</T>
                              </span>
                            ) : null}
                            <Badge size="sm" variant={VERDICT_BADGE_VARIANT[scenario.verdict]}>
                              {scenario.verdict}
                            </Badge>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                ) : null}
              </li>
            );
          })}
        </ul>
        {shown ? (
          <div className="flex flex-col gap-3 p-3">
            <h3 className="m-0 text-sm font-medium break-words">{shown.scenario.scenario}</h3>
            <ScenarioEvidence
              key={`${shown.run.runId}:${shown.scenario.index}`}
              environmentId={environmentId}
              threadRef={props.threadRef}
              run={shown.run}
              scenario={shown.scenario}
            />
          </div>
        ) : null}
      </div>
      {shown ? (
        <div className="flex flex-wrap items-center justify-end gap-2 border-t p-2">
          {config?.availableEditors.includes("file-manager") === true ? (
            <Button size="sm" variant="outline" onClick={() => void openFolder(shown.run.dir)}>
              <FolderOpenIcon aria-hidden />
              <T>Evidence folder</T>
            </Button>
          ) : null}
          {shown.scenario.verdict === "FAIL" ? (
            <ThreadDetailsBugReport
              key={`${shown.run.runId}:${shown.scenario.index}`}
              environmentId={environmentId}
              threadId={threadId}
              run={shown.run}
              scenario={shown.scenario}
            />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
