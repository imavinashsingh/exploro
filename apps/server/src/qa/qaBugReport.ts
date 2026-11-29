import {
  type QaBugReport,
  type QaBugReportInput,
  type QaReplayStep,
  QaRunError,
  type QaScenario,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { threadProvidedSecretsInOrder } from "./providedSecrets.ts";
import { redactText, redactUrl } from "./qaEvidence.ts";
import { describeStep, redactValues } from "./qaReplay.ts";
import * as QaRuns from "./QaRuns.ts";

const MAX_STEPS = 30;
const URL_IN_TEXT = /https?:\/\/[^\s<>"'`)\]]+/g;
const PLACEHOLDER = /\{\{(secret|cred):[^}]*\}\}/g;
// An email's `@` follows a word character; a handle GitHub would notify does not.
const MENTION = /(^|[^\w`/.])@([A-Za-z0-9][\w-]*(?:\/[\w.-]+)?)/g;

/** Removes the thread's passwords and the credentials URLs and headers carry. */
const scrubber = (secrets: ReadonlyArray<string>) => (text: string) =>
  redactText(
    redactValues(text, secrets)
      .replaceAll("[hidden]", "[password]")
      .replace(PLACEHOLDER, (_match, kind: string) =>
        kind === "secret" ? "[password]" : "[remembered value]",
      )
      .replace(URL_IN_TEXT, (url) => {
        const redacted = redactUrl(url);
        // `redactUrl` also normalizes, so keep the original unless it removed something.
        return redacted.includes("REDACTED") || /\/\/[^/?#]*@/.test(url) ? redacted : url;
      }),
  );

/** Stops pasted text from notifying people or vanishing as an HTML tag on GitHub. */
const asProse = (text: string) =>
  text.replace(MENTION, "$1`@$2`").replace(/<(?=[A-Za-z!/])/g, "\\<");

const codeBlock = (lines: ReadonlyArray<string>) => {
  const body = lines.join("\n");
  const longest = Math.max(2, ...(body.match(/`+/g) ?? []).map((ticks) => ticks.length));
  const fence = "`".repeat(longest + 1);
  return [fence, body, fence];
};

const numbered = (steps: ReadonlyArray<string>, start = 1) =>
  steps.map((step, index) => `${start + index}. ${step}`);

const stepText = (step: QaReplayStep) =>
  step.kind === "unreplayable" ? `${step.action} (details not recorded)` : describeStep(step);

const OTHER_STEPS_HEADINGS = {
  agent: "Steps (agent's report)",
  browser: "Browser actions (names only)",
  replay: "Regression script (may include steps that did not run)",
} as const;

/**
 * One failed scenario as Markdown for an issue tracker. `loggedSteps` are the run's browser steps
 * up to this verdict, or null when they cannot be read.
 */
export function renderBugReport(
  scenario: QaScenario,
  loggedSteps: ReadonlyArray<QaReplayStep> | null,
  secrets: ReadonlyArray<string>,
): QaBugReport {
  const scrub = scrubber(secrets);
  const prose = (text: string) => asProse(scrub(text));
  const lines = [`## ${prose(scenario.scenario).replace(/\s+/g, " ")}`, ""];
  const section = (heading: string, body: ReadonlyArray<string>) =>
    lines.push(`### ${heading}`, "", ...body, "");

  if (scenario.severity) lines.push(`**Severity:** ${scenario.severity}`);
  if (scenario.pageUrl) lines.push(`**Page:** ${prose(redactUrl(scenario.pageUrl))}`);
  if (scenario.severity || scenario.pageUrl) lines.push("");
  if (scenario.expected) section("Expected (agent's report)", [prose(scenario.expected)]);
  if (scenario.actual) section("Actual (agent's report)", [prose(scenario.actual)]);

  const stepLogAvailable = loggedSteps !== null;
  let omittedStepCount = 0;
  if (loggedSteps !== null) {
    const steps = loggedSteps.map((step) => prose(stepText(step)));
    omittedStepCount = Math.max(0, steps.length - MAX_STEPS);
    section(
      "Recorded browser steps (successful actions only)",
      omittedStepCount === 0
        ? numbered(steps)
        : [
            ...numbered(steps.slice(0, 1)),
            "",
            `_${omittedStepCount} steps left out._`,
            "",
            ...numbered(steps.slice(1 - MAX_STEPS), omittedStepCount + 2),
          ],
    );
  } else if (scenario.stepsSource !== "replay") {
    lines.push("_The run's recorded browser steps are not available._", "");
  }

  // Action names add nothing beside the step log.
  const showOtherSteps =
    scenario.steps.length > 0 && !(stepLogAvailable && scenario.stepsSource === "browser");
  const otherSteps = showOtherSteps ? numbered(scenario.steps.map(prose)) : [];
  const otherHeading =
    scenario.stepsSource === null
      ? "Steps (source not recorded)"
      : OTHER_STEPS_HEADINGS[scenario.stepsSource];
  if (otherSteps.length > 0) section(otherHeading, otherSteps);
  if (scenario.note.trim()) section("Agent's notes", [prose(scenario.note)]);

  const requests = scenario.failedRequests.map(
    (request) =>
      `${request.status ?? "ERR"} ${request.method} ${scrub(redactUrl(request.url))}${
        request.errorText ? ` (${scrub(request.errorText)})` : ""
      }`,
  );
  const errors = scenario.consoleErrors.map(scrub);
  const counted = (label: string, shown: number, total: number) =>
    total === 0 ? `${label}: none` : `${label} (${shown} of ${total} shown):`;
  section("Errors since the previous verdict", [
    counted("Failed requests", requests.length, scenario.failedRequestCount),
    ...(requests.length > 0 ? ["", ...codeBlock(requests)] : []),
    "",
    counted("Console errors", errors.length, scenario.consoleErrorCount),
    ...(errors.length > 0 ? ["", ...codeBlock(errors)] : []),
  ]);

  if (scenario.screenshotPath) {
    const name = scenario.screenshotPath.split(/[\\/]/).at(-1) ?? "";
    lines.push(`Attach screenshot: \`${name}\``, "");
  }
  return { markdown: `${lines.join("\n").trimEnd()}\n`, stepLogAvailable, omittedStepCount };
}

export const buildBugReport = Effect.fn("QaBugReport.build")(function* (input: QaBugReportInput) {
  const qaRuns = yield* QaRuns.QaRuns;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const run = (yield* qaRuns.list(input.threadId)).find(
    (candidate) => candidate.runId === input.runId,
  );
  const scenario = run?.scenarios.find((candidate) => candidate.index === input.scenarioIndex);
  if (!run || !scenario) {
    return yield* new QaRunError({ message: "That scenario no longer exists." });
  }
  // Without the passwords the report could leak one, so a failed read fails the report.
  const secrets = yield* threadProvidedSecretsInOrder(threads, input.threadId).pipe(
    Effect.mapError(
      (cause) => new QaRunError({ message: "Could not read the test's thread.", cause }),
    ),
  );
  const { stepCount } = scenario;
  // A replay logs no steps, and a log shorter than the verdict's position has lost some.
  const loggedSteps =
    run.kind === "regression" || stepCount === null || stepCount === 0
      ? null
      : yield* qaRuns.readSteps(run).pipe(
          Effect.map((steps) => (steps.length < stepCount ? null : steps.slice(0, stepCount))),
          Effect.orElseSucceed(() => null),
        );
  return renderBugReport(scenario, loggedSteps, secrets);
});
