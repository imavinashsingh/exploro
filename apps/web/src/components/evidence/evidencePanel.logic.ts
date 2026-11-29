import {
  currentQaScenarios,
  type QaRun,
  type QaScenario,
  type QaVerdict,
} from "@t3tools/contracts";

export interface EvidenceEntry {
  readonly run: QaRun;
  /** The 1-based number of an exploratory run, oldest first; null for a regression replay. */
  readonly attempt: number | null;
}

/** The thread's runs as the panel lists them, keeping the server's newest-first order. */
export function evidenceEntries(runs: ReadonlyArray<QaRun>): ReadonlyArray<EvidenceEntry> {
  let remaining = runs.filter((run) => run.kind === "exploratory").length;
  return runs.map((run) => ({
    run,
    attempt: run.kind === "exploratory" ? remaining-- : null,
  }));
}

export interface EvidenceSelection {
  readonly runId: string;
  /** Null for the run's default scenario. */
  readonly index: number | null;
  /** Chosen in the latest run, so a newer run takes over. */
  readonly followsLatest: boolean;
}

const VERDICT_ORDER: Readonly<Record<QaVerdict, number>> = {
  FAIL: 0,
  BLOCKED: 1,
  INCONCLUSIVE: 2,
  PASS: 3,
  SKIPPED: 4,
};

/** Scenarios needing attention first, otherwise in the order they were recorded. */
const byAttention = (scenarios: ReadonlyArray<QaScenario>) =>
  scenarios.toSorted((left, right) => rank(left) - rank(right));

/** A corrected result goes last and asks for nothing. */
const rank = (scenario: QaScenario) =>
  (scenario.supersededBy ?? null) === null ? VERDICT_ORDER[scenario.verdict] : 5;

const needsAttention = (scenario: QaScenario) => rank(scenario) < 3;

/** The run and scenario to show; the scenario is null while the run has no results. */
export function evidenceView(
  runs: ReadonlyArray<QaRun>,
  selection: EvidenceSelection | null,
): { readonly run: QaRun; readonly scenario: QaScenario | null } | null {
  const latest = runs[0];
  if (!latest) return null;
  const chosen = runs.find((run) => run.runId === selection?.runId);
  const stale = selection?.followsLatest === true && chosen !== latest;
  const run = chosen && !stale ? chosen : latest;
  const picked =
    run === chosen
      ? run.scenarios.find((scenario) => scenario.index === selection?.index)
      : undefined;
  return { run, scenario: picked ?? byAttention(run.scenarios)[0] ?? null };
}

const SHORT_LIST = 3;

/**
 * The scenarios the list shows. Ones needing attention are never hidden; the rest only fill a short
 * list, besides the selected one.
 */
export function listedScenarios(
  scenarios: ReadonlyArray<QaScenario>,
  selectedIndex: number | null,
  showAll: boolean,
): { readonly visible: ReadonlyArray<QaScenario>; readonly hiddenCount: number } {
  const ordered = byAttention(scenarios);
  const visible = showAll
    ? ordered
    : ordered.filter(
        (scenario, position) =>
          needsAttention(scenario) || position < SHORT_LIST || scenario.index === selectedIndex,
      );
  return { visible, hiddenCount: ordered.length - visible.length };
}

export const failureCount = (run: QaRun | undefined) =>
  currentQaScenarios(run?.scenarios ?? []).filter((scenario) => scenario.verdict === "FAIL").length;

/** A pass whose evidence still shows errors, which deserves a second look. */
export const passedWithErrors = (scenario: QaScenario) =>
  scenario.verdict === "PASS" &&
  (scenario.failedRequestCount > 0 || scenario.consoleErrorCount > 0);
