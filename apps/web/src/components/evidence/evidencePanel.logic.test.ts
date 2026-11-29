import type { QaRun, QaScenario, QaVerdict } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { evidenceEntries, selectedScenario } from "./evidencePanel.logic";
import { useEvidenceSelectionStore } from "./evidenceSelectionStore";

const scenario = (index: number, verdict: QaVerdict) => ({ index, verdict }) as QaScenario;
const run = (runId: string, kind: QaRun["kind"], scenarios: ReadonlyArray<QaScenario>) =>
  ({ runId, kind, scenarios }) as unknown as QaRun;

const runs = [
  run("retest", "exploratory", [scenario(0, "PASS"), scenario(1, "FAIL")]),
  run("replay", "regression", [scenario(0, "PASS")]),
  run("first", "exploratory", [scenario(0, "FAIL")]),
];

describe("evidence panel", () => {
  it("numbers exploratory runs from the oldest and leaves replays unnumbered", () => {
    expect(evidenceEntries(runs).map((entry) => [entry.run.runId, entry.attempt])).toEqual([
      ["retest", 2],
      ["replay", null],
      ["first", 1],
    ]);
  });

  it("selects the latest run's failure until the user picks another scenario", () => {
    const shown = (selection: Parameters<typeof selectedScenario>[1]) => {
      const selected = selectedScenario(runs, selection);
      return [selected?.run.runId, selected?.scenario.index];
    };
    expect(shown(null)).toEqual(["retest", 1]);
    expect(shown({ runId: "first", index: 0 })).toEqual(["first", 0]);
    // A deleted run falls back to the default.
    expect(shown({ runId: "gone", index: 0 })).toEqual(["retest", 1]);
  });

  it("reopens a closed attempt when one of its scenarios is chosen", () => {
    const store = useEvidenceSelectionStore.getState();
    store.setRunOpen("thread", "first", false);
    store.select("thread", { runId: "first", index: 0 });
    expect(useEvidenceSelectionStore.getState().openRunsByThreadKey.thread?.first).toBe(true);
  });
});
