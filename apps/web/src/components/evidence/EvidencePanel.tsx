import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  currentQaScenarios,
  type QaRun,
  type QaScenario,
  type QaVerdict,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { T, Var, useGT } from "gt-react";
import {
  BanIcon,
  CheckIcon,
  ChevronDownIcon,
  CircleHelpIcon,
  FolderOpenIcon,
  type LucideIcon,
  MinusIcon,
  MoreHorizontalIcon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope } from "../../state/session";
import { shellEnvironment } from "../../state/shell";
import { useAtomCommand } from "../../state/use-atom-command";
import { ThreadDetailsBugReport } from "../chat/ThreadDetailsBugReport";
import {
  formatVideoOffset,
  runStartedLabel,
  VERDICT_BADGE_VARIANT,
} from "../chat/threadDetailsTestRun.logic";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "../ui/menu";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  evidenceEntries,
  type EvidenceEntry,
  evidenceView,
  listedScenarios,
  passedWithErrors,
} from "./evidencePanel.logic";
import { useEvidenceSelectionStore } from "./evidenceSelectionStore";
import { ScenarioEvidence } from "./ScenarioEvidence";

// Each verdict has its own shape, so the list does not rely on colour.
const VERDICT_MARKS: Readonly<
  Record<QaVerdict, { readonly icon: LucideIcon; readonly color: string; readonly bar: string }>
> = {
  FAIL: { icon: XIcon, color: "text-destructive-foreground", bar: "bg-destructive" },
  BLOCKED: { icon: BanIcon, color: "text-warning-foreground", bar: "bg-warning" },
  INCONCLUSIVE: { icon: CircleHelpIcon, color: "text-warning-foreground", bar: "bg-warning" },
  PASS: { icon: CheckIcon, color: "text-success-foreground", bar: "bg-success" },
  SKIPPED: { icon: MinusIcon, color: "text-muted-foreground", bar: "bg-muted-foreground" },
};

function AttemptName(props: { readonly entry: EvidenceEntry }) {
  return props.entry.attempt === null ? (
    <T>Regression replay</T>
  ) : (
    <T>
      Attempt <Var>{props.entry.attempt}</Var>
    </T>
  );
}

/** The run's totals, in words and as one proportional bar. */
function RunTotals(props: { readonly run: QaRun }) {
  const gt = useGT();
  const count = (verdict: QaVerdict) =>
    currentQaScenarios(props.run.scenarios).filter((scenario) => scenario.verdict === verdict)
      .length;
  const totals = (
    [
      ["PASS", gt("{count} passed", { count: count("PASS") })],
      ["FAIL", gt("{count} failed", { count: count("FAIL") })],
      ["BLOCKED", gt("{count} blocked", { count: count("BLOCKED") })],
      ["INCONCLUSIVE", gt("{count} inconclusive", { count: count("INCONCLUSIVE") })],
      ["SKIPPED", gt("{count} skipped", { count: count("SKIPPED") })],
    ] as const
  ).filter(([verdict]) => count(verdict) > 0);
  return (
    <>
      <div className="flex flex-wrap gap-x-3 px-3 pb-2 text-xs font-medium">
        {totals.length === 0 ? (
          <span className="font-normal text-muted-foreground">
            <T>No results in this run yet.</T>
          </span>
        ) : (
          totals.map(([verdict, label]) => (
            <span key={verdict} className={VERDICT_MARKS[verdict].color}>
              {label}
            </span>
          ))
        )}
      </div>
      <div className="flex h-0.5 shrink-0 gap-px bg-border" aria-hidden>
        {totals.map(([verdict]) => (
          <span
            key={verdict}
            className={VERDICT_MARKS[verdict].bar}
            style={{ flex: `${count(verdict)} 1 0` }}
          />
        ))}
      </div>
    </>
  );
}

function ScenarioRow(props: {
  readonly run: QaRun;
  readonly scenario: QaScenario;
  readonly current: boolean;
  readonly onSelect: () => void;
}) {
  const gt = useGT();
  const { scenario } = props;
  const mark = VERDICT_MARKS[scenario.verdict];
  return (
    <li>
      <button
        type="button"
        className={`flex w-full items-center gap-2 px-3 py-1.5 text-start text-xs ${
          props.current ? "bg-accent font-medium" : "hover:bg-accent/60"
        }`}
        aria-current={props.current ? "true" : undefined}
        onClick={props.onSelect}
      >
        <mark.icon
          className={`size-3.5 shrink-0 ${mark.color}`}
          role="img"
          aria-label={scenario.verdict}
        />
        <span className="min-w-0 flex-1 truncate">{scenario.scenario}</span>
        {passedWithErrors(scenario) ? (
          <span className="flex shrink-0 items-center gap-1 text-2xs text-warning-foreground">
            <TriangleAlertIcon aria-hidden className="size-3" />
            <T>Has errors</T>
          </span>
        ) : null}
        {scenario.supersededBy !== null ? (
          <span className="shrink-0 text-2xs text-muted-foreground">
            <T>Corrected</T>
          </span>
        ) : null}
        {scenario.verdict === "PASS" ? null : (
          <Badge size="sm" variant={VERDICT_BADGE_VARIANT[scenario.verdict]}>
            {scenario.verdict}
          </Badge>
        )}
        {props.run.video && scenario.videoOffsetMs !== null ? (
          <Tooltip>
            <TooltipTrigger
              render={<span className="shrink-0 font-mono text-2xs text-muted-foreground" />}
            >
              {formatVideoOffset(scenario.videoOffsetMs)}
            </TooltipTrigger>
            <TooltipPopup side="top">{gt("Position in the run's video")}</TooltipPopup>
          </Tooltip>
        ) : null}
      </button>
    </li>
  );
}

/** An inspector for the thread's test runs: pick a run and a result, then check its proof. */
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
  // The run whose collapsed passes the user expanded.
  const [expandedRunId, setExpandedRunId] = useState<string | null>(null);

  const runs = runsQuery.data?.runs ?? [];
  const view = evidenceView(runs, selection);

  if (view === null) {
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

  const { run, scenario } = view;
  const entries = evidenceEntries(runs);
  const entry = entries.find((candidate) => candidate.run === run)!;
  const showAll = expandedRunId === run.runId;
  const list = listedScenarios(run.scenarios, scenario?.index ?? null, showAll);
  const collapsible = showAll && listedScenarios(run.scenarios, null, false).hiddenCount > 0;
  const choose = (runId: string, index: number | null) =>
    select(threadKey, { runId, index, followsLatest: runId === runs[0]?.runId });
  const canOpenFolder = config?.availableEditors.includes("file-manager") === true;

  const openFolder = async () => {
    if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) return;
    const result = await openInEditor({
      environmentId,
      input: { cwd: run.dir, editor: "file-manager" },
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
      <div className="flex flex-wrap items-center gap-2 px-3 pt-2 pb-1.5">
        <Menu>
          <MenuTrigger render={<Button size="xs" variant="outline" />}>
            <AttemptName entry={entry} />
            <ChevronDownIcon aria-hidden />
          </MenuTrigger>
          <MenuPopup align="start">
            <MenuRadioGroup
              value={run.runId}
              onValueChange={(runId: string) => choose(runId, null)}
            >
              {entries.map((option) => (
                <MenuRadioItem key={option.run.runId} value={option.run.runId} closeOnClick>
                  <span className="flex gap-3">
                    <AttemptName entry={option} />
                    <span className="text-muted-foreground">{runStartedLabel(option.run)}</span>
                  </span>
                </MenuRadioItem>
              ))}
            </MenuRadioGroup>
          </MenuPopup>
        </Menu>
        <span className="text-2xs text-muted-foreground">
          {run.finishedAt === null
            ? gt("Running", { $context: "test run status" })
            : runStartedLabel(run)}
        </span>
      </div>
      <RunTotals run={run} />

      {run.scenarios.length > 0 ? (
        <div className="max-h-2/5 shrink-0 overflow-y-auto border-b py-1">
          <ul className="m-0 list-none p-0">
            {list.visible.map((item) => (
              <ScenarioRow
                key={item.index}
                run={run}
                scenario={item}
                current={item.index === scenario?.index}
                onSelect={() => choose(run.runId, item.index)}
              />
            ))}
          </ul>
          {list.hiddenCount > 0 || collapsible ? (
            <button
              type="button"
              className="w-full px-3 py-1 ps-8.5 text-start text-xs text-muted-foreground hover:bg-accent/60"
              aria-expanded={showAll}
              onClick={() => setExpandedRunId(showAll ? null : run.runId)}
            >
              {showAll ? (
                <T>Show fewer</T>
              ) : (
                <T>
                  Show <Var>{list.hiddenCount}</Var> more
                </T>
              )}
            </button>
          ) : null}
        </div>
      ) : null}

      {scenario ? (
        <>
          <div className="flex flex-wrap items-start gap-2 px-3 pt-2.5 pb-2">
            <h3 className="m-0 min-w-40 flex-1 text-sm font-medium break-words">
              {scenario.scenario}
            </h3>
            {scenario.verdict === "FAIL" && scenario.supersededBy === null ? (
              <ThreadDetailsBugReport
                key={`${run.runId}:${scenario.index}`}
                environmentId={environmentId}
                threadId={threadId}
                run={run}
                scenario={scenario}
              />
            ) : null}
            {canOpenFolder ? (
              <Menu>
                <MenuTrigger
                  render={
                    <Button size="icon-sm" variant="outline" aria-label={gt("More actions")} />
                  }
                >
                  <MoreHorizontalIcon aria-hidden />
                </MenuTrigger>
                <MenuPopup align="end">
                  <MenuItem onClick={() => void openFolder()}>
                    <FolderOpenIcon className="size-3.5" />
                    <T>Evidence folder</T>
                  </MenuItem>
                </MenuPopup>
              </Menu>
            ) : null}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            <ScenarioEvidence
              key={`${run.runId}:${scenario.index}`}
              environmentId={environmentId}
              threadRef={props.threadRef}
              run={run}
              scenario={scenario}
            />
          </div>
        </>
      ) : null}
    </div>
  );
}
