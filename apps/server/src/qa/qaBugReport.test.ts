import { type QaReplayStep, type QaScenario } from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";

import { renderBugReport } from "./qaBugReport.ts";

const scenario = (overrides: Partial<QaScenario> = {}): QaScenario => ({
  index: 0,
  scenario: "Coupon accepts a negative value",
  verdict: "FAIL",
  note: "Total went negative",
  severity: "major",
  steps: ["Apply -5"],
  stepsSource: "agent",
  pageUrl: "https://shop.test/orders?session=abc",
  pageTitle: "Orders",
  recordedAt: "2026-01-01T00:00:00.000Z",
  videoOffsetMs: null,
  screenshotPath: "C:\\Users\\me\\qa-runs\\run\\evidence\\01-coupon.png",
  consolePath: null,
  networkPath: null,
  errorsPath: null,
  errorSeq: 0,
  screenshotAt: null,
  actionCount: 0,
  supersededBy: null,
  issue: null,
  consoleErrorCount: 0,
  failedRequestCount: 12,
  consoleErrors: [],
  failedRequests: [{ method: "POST", url: "https://shop.test/api/coupon", status: 500 }],
  checks: [],
  stepCount: 2,
  visual: null,
  ...overrides,
});

const target = { selector: "#coupon", display: "getByLabel('Coupon')" };
const steps: ReadonlyArray<QaReplayStep> = [
  { kind: "navigate", url: "https://shop.test/login?token=t0p" },
  { kind: "type", target, text: "{{secret:1}}" },
];

describe("renderBugReport", () => {
  it("reports recorded steps and keeps secrets and local paths out", () => {
    const report = renderBugReport(
      scenario({
        note: "Signed in with hunter_2 at https://shop.test/a?api_key=k1",
        consoleErrorCount: 1,
        consoleErrors: ["``` hunter_2 rejected"],
      }),
      steps,
      ["hunter_2"],
    );
    assert.include(report.markdown, "### Recorded browser steps (successful actions only)");
    assert.include(report.markdown, "1. Open https://shop.test/login?token=REDACTED");
    assert.include(report.markdown, "2. Type \"[password]\" into getByLabel('Coupon')");
    assert.include(report.markdown, "### Steps (agent's report)\n\n1. Apply -5");
    assert.include(report.markdown, "Failed requests (1 of 12 shown):");
    assert.include(report.markdown, "**Recorded at:** 2026-01-01T00:00:00.000Z");
    assert.include(report.markdown, "````\n``` [password] rejected\n````");
    assert.include(report.markdown, "Attach screenshot: `01-coupon.png`");
    for (const leaked of ["hunter_2", "t0p", "abc", "k1", "Users"])
      assert.notInclude(report.markdown, leaked);
  });

  it("does not notify people or hide tags, and leaves emails alone", () => {
    const { markdown } = renderBugReport(
      scenario({ actual: "@octocat saw <b> sent to qa@shop.test" }),
      steps,
      [],
    );
    assert.include(markdown, "`@octocat` saw \\<b> sent to qa@shop.test");
  });

  it("keeps the first and latest steps of a long run", () => {
    const long = Array.from({ length: 40 }, (_, index): QaReplayStep => ({
      kind: "press",
      key: `K${index + 1}`,
    }));
    const report = renderBugReport(scenario(), long, []);
    assert.strictEqual(report.omittedStepCount, 10);
    assert.include(report.markdown, "1. Press K1\n\n_10 steps left out._\n\n12. Press K12");
    assert.include(report.markdown, "40. Press K40");
    assert.notInclude(report.markdown, "Press K11\n");
  });

  it("says when steps or their source are unknown and omits empty fields", () => {
    const report = renderBugReport(
      scenario({ stepsSource: null, severity: undefined, pageUrl: null, screenshotPath: null }),
      null,
      [],
    );
    assert.isFalse(report.stepLogAvailable);
    assert.include(report.markdown, "recorded browser steps are not available");
    assert.include(report.markdown, "### Steps (source not recorded)");
    for (const absent of ["Severity", "**Page:**", "Expected", "Attach screenshot"])
      assert.notInclude(report.markdown, absent);
  });
});
