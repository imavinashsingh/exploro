import type { QaRun, QaScenario } from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";

import { evidenceReply, finishReply } from "./replies.ts";

const scenario = (overrides: Partial<QaScenario>): QaScenario => ({
  index: 0,
  scenario: "Phone with 9 digits is rejected",
  verdict: "PASS",
  note: "Phone must be 10 digits",
  steps: ["type", "click"],
  stepsSource: "browser",
  pageUrl: "https://shop.test/apply",
  pageTitle: "Apply",
  recordedAt: "2026-01-01T00:00:00.000Z",
  videoOffsetMs: null,
  screenshotPath: "/runs/run/evidence/01.png",
  consolePath: "/runs/run/evidence/01.console.json",
  networkPath: "/runs/run/evidence/01.network.json",
  errorsPath: null,
  errorSeq: 0,
  screenshotAt: null,
  actionCount: 2,
  supersededBy: null,
  issue: null,
  consoleErrorCount: 0,
  failedRequestCount: 0,
  consoleErrors: [],
  failedRequests: [],
  checks: [{ kind: "textVisible", text: "Phone must be 10 digits" }],
  stepCount: 2,
  visual: null,
  ...overrides,
});

describe("evidenceReply", () => {
  it("returns only what the agent cannot know yet", () => {
    assert.deepStrictEqual(evidenceReply(scenario({ index: 4 }), []), {
      index: 4,
      verdict: "PASS",
      droppedChecks: [],
    });
  });

  it("keeps a downgrade, dropped checks, and page errors", () => {
    const droppedChecks = [{ check: "textVisible", reason: "Not on the page." }];
    const reply = evidenceReply(
      scenario({
        verdict: "INCONCLUSIVE",
        requestedVerdict: "PASS",
        downgradeReason: "No screenshot.",
        consoleErrorCount: 1,
        consoleErrors: ["boom"],
      }),
      droppedChecks,
    );
    assert.deepStrictEqual(reply, {
      index: 0,
      verdict: "INCONCLUSIVE",
      requestedVerdict: "PASS",
      downgradeReason: "No screenshot.",
      droppedChecks,
      consoleErrorCount: 1,
      consoleErrors: ["boom"],
    });
  });
});

describe("finishReply", () => {
  it("counts current results and lists only those that did not pass", () => {
    const run = {
      runId: "run-1",
      dir: "/runs/run",
      reportMarkdownPath: "/runs/run/report.md",
      reportHtmlPath: "/runs/run/report.html",
      videoUnavailableReason: null,
      scenarios: [
        scenario({ index: 0 }),
        scenario({ index: 1, verdict: "FAIL", supersededBy: 2 }),
        scenario({ index: 2, scenario: "Consent is required", verdict: "FAIL" }),
      ],
    } as unknown as QaRun;
    const reply = finishReply(run, {
      changes: [{ kind: "added", id: "n1", before: null, after: "Apply is under Orders." }],
      refused: [],
    });
    assert.deepStrictEqual(reply.run?.totals, {
      PASS: 1,
      FAIL: 1,
      BLOCKED: 0,
      INCONCLUSIVE: 0,
      SKIPPED: 0,
    });
    assert.deepStrictEqual(reply.run?.notPassed, [
      { index: 2, scenario: "Consent is required", verdict: "FAIL" },
    ]);
    assert.deepStrictEqual(reply.notes.changes, [{ kind: "added", id: "n1" }]);
  });
});
