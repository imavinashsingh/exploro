import type { QaRun, QaScenario, QaVerdict } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  evidenceEntries,
  type EvidenceSelection,
  evidenceView,
  listedScenarios,
} from "./evidencePanel.logic";

const scenario = (index: number, verdict: QaVerdict) => ({ index, verdict }) as QaScenario;
const run = (runId: string, kind: QaRun["kind"], scenarios: ReadonlyArray<QaScenario>) =>
  ({ runId, kind, scenarios }) as unknown as QaRun;

const runs = [
  run("retest", "exploratory", [scenario(0, "PASS"), scenario(1, "FAIL")]),
  run("replay", "regression", [scenario(0, "PASS")]),
  run("first", "exploratory", [scenario(0, "FAIL")]),
];

const shown = (list: ReadonlyArray<QaRun>, selection: EvidenceSelection | null) => {
  const view = evidenceView(list, selection);
  return [view?.run.runId, view?.scenario?.index ?? null];
};

describe("evidence panel", () => {
  it("numbers exploratory runs from the oldest and leaves replays unnumbered", () => {
    expect(evidenceEntries(runs).map((entry) => [entry.run.runId, entry.attempt])).toEqual([
      ["retest", 2],
      ["replay", null],
      ["first", 1],
    ]);
  });

  it("shows the latest run's failure until the user picks another scenario", () => {
    expect(shown(runs, null)).toEqual(["retest", 1]);
    expect(shown(runs, { runId: "first", index: 0, followsLatest: false })).toEqual(["first", 0]);
    expect(shown(runs, { runId: "replay", index: null, followsLatest: false })).toEqual([
      "replay",
      0,
    ]);
    // A deleted run falls back to the default.
    expect(shown(runs, { runId: "gone", index: 0, followsLatest: false })).toEqual(["retest", 1]);
  });

  it("moves to a new attempt only if the user was on the latest one", () => {
    const retested = [run("third", "exploratory", []), ...runs];
    expect(shown(retested, { runId: "retest", index: 0, followsLatest: true })).toEqual([
      "third",
      null,
    ]);
    expect(shown(retested, { runId: "first", index: 0, followsLatest: false })).toEqual([
      "first",
      0,
    ]);
  });

  it("lists problems first and collapses only extra passes and skips", () => {
    const listed = (
      verdicts: ReadonlyArray<QaVerdict>,
      selected: number | null,
      showAll = false,
    ) => {
      const result = listedScenarios(
        verdicts.map((verdict, index) => scenario(index, verdict)),
        selected,
        showAll,
      );
      return [result.visible.map((entry) => entry.index), result.hiddenCount];
    };
    const mixed = ["PASS", "SKIPPED", "INCONCLUSIVE", "PASS", "BLOCKED", "FAIL"] as const;
    expect(listed(mixed, null)).toEqual([[5, 4, 2], 3]);
    // The selected pass stays visible.
    expect(listed(mixed, 3)).toEqual([[5, 4, 2, 3], 2]);
    expect(listed(mixed, null, true)).toEqual([[5, 4, 2, 0, 3, 1], 0]);
    expect(listed(["FAIL", "FAIL", "FAIL", "FAIL", "PASS"], null)).toEqual([[0, 1, 2, 3], 1]);
    expect(listed(["PASS", "PASS", "PASS", "PASS", "PASS"], null)).toEqual([[0, 1, 2], 2]);
  });
});
