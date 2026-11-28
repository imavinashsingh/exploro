import type { QaRun, QaScenario } from "@t3tools/contracts";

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

/** The chosen scenario, or the latest run's first failure, or its first scenario. */
export function selectedScenario(
  runs: ReadonlyArray<QaRun>,
  selection: { readonly runId: string; readonly index: number } | null,
): { readonly run: QaRun; readonly scenario: QaScenario } | null {
  const chosenRun = runs.find((run) => run.runId === selection?.runId);
  const chosen = chosenRun?.scenarios.find((scenario) => scenario.index === selection?.index);
  if (chosenRun && chosen) return { run: chosenRun, scenario: chosen };
  const latest = runs[0];
  const scenario =
    latest?.scenarios.find((candidate) => candidate.verdict === "FAIL") ?? latest?.scenarios[0];
  return latest && scenario ? { run: latest, scenario } : null;
}

export const failureCount = (run: QaRun | undefined) =>
  run?.scenarios.filter((scenario) => scenario.verdict === "FAIL").length ?? 0;

/** A pass whose evidence still shows errors, which deserves a second look. */
export const passedWithErrors = (scenario: QaScenario) =>
  scenario.verdict === "PASS" &&
  (scenario.failedRequestCount > 0 || scenario.consoleErrorCount > 0);
