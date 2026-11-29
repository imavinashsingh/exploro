/** One failed result as text ready to paste into an issue: GitHub Markdown and Jira markup. */
import type { QaRun, QaScenario } from "@t3tools/contracts";

import type { QaActionEntry } from "./qaActionLog.ts";
import { type QaResultErrors, requestLine } from "./qaErrorLog.ts";

/** Steps and errors the pasted text shows; the bundle's files hold all of them. */
const FIRST_STEPS = 3;
const LAST_STEPS = 20;
const KEY_ERRORS = 10;

export interface QaIssue {
  readonly run: QaRun;
  readonly scenario: QaScenario;
  /** The run's browser actions up to this result. */
  readonly actions: ReadonlyArray<QaActionEntry>;
  readonly errors: QaResultErrors | null;
  /** Names of the files beside the text, for attaching. */
  readonly attachments: ReadonlyArray<string>;
}

const stepText = (action: QaActionEntry) =>
  `${action.error === null ? "" : "FAILED: "}${action.description}${
    action.error === null ? "" : ` (${action.error})`
  } [${action.timestamp}]`.replace(/\s+/g, " ");

export const allSteps = (actions: ReadonlyArray<QaActionEntry>) =>
  actions.map((action, index) => `${index + 1}. ${stepText(action)}`);

function shownSteps(actions: ReadonlyArray<QaActionEntry>) {
  const numbered = actions.map((action, index) => ({ number: index + 1, text: stepText(action) }));
  if (numbered.length <= FIRST_STEPS + LAST_STEPS)
    return { first: numbered, last: [] as typeof numbered, leftOut: 0 };
  return {
    first: numbered.slice(0, FIRST_STEPS),
    last: numbered.slice(-LAST_STEPS),
    leftOut: numbered.length - FIRST_STEPS - LAST_STEPS,
  };
}

function facts({ run, scenario, actions, errors }: QaIssue) {
  const takenOver = run.takeovers.some((takeover) => takeover.startedAt <= scenario.recordedAt);
  const startingPage = actions
    .find((action) => action.description.startsWith("Open "))
    ?.description.slice(5);
  const keyErrors = errors
    ? [
        ...errors.requests.slice(-KEY_ERRORS).map((r) => `${r.timestamp} ${requestLine(r)}`),
        ...errors.console
          .slice(-KEY_ERRORS)
          .map((entry) => `${entry.timestamp} ${entry.text.replace(/\s+/g, " ")}`),
      ]
    : [];
  const errorTotal = errors
    ? errors.console.length +
      errors.consoleLeftOut +
      errors.requests.length +
      errors.requestsLeftOut +
      errors.lost
    : 0;
  return {
    startingPage: startingPage ?? scenario.pageUrl,
    takenOver,
    keyErrors,
    errorNote:
      keyErrors.length === 0
        ? "None seen since the previous result."
        : `Showing ${keyErrors.length} of ${errorTotal} seen since the previous result. That does not show they caused it.`,
  };
}

const TAKEOVER =
  "The tester controlled the browser during this run. Their steps are not recorded, so some are missing.";
const NO_STEPS = "No browser actions were recorded.";
const agentLabel = (scenario: QaScenario) =>
  scenario.stepsSource === "agent" && scenario.steps.length > 0;

/** Stops pasted text from notifying people or vanishing as an HTML tag on GitHub. */
const markdownProse = (text: string) =>
  text
    .replace(/(^|[^\w`/.])@([A-Za-z0-9][\w-]*(?:\/[\w.-]+)?)/g, "$1`@$2`")
    .replace(/<(?=[A-Za-z!/])/g, "\\<");

const fenced = (lines: ReadonlyArray<string>) => {
  const body = lines.join("\n");
  const longest = Math.max(2, ...(body.match(/`+/g) ?? []).map((ticks) => ticks.length));
  const fence = "`".repeat(longest + 1);
  return [fence, body, fence];
};

export function renderGithubIssue(issue: QaIssue): string {
  const { scenario, attachments } = issue;
  const { startingPage, takenOver, keyErrors, errorNote } = facts(issue);
  const steps = shownSteps(issue.actions);
  const list = (items: typeof steps.first) =>
    items.map((step) => `${step.number}. ${markdownProse(step.text)}`);
  const section = (heading: string, body: ReadonlyArray<string>) => [
    `### ${heading}`,
    "",
    ...body,
    "",
  ];
  return `${[
    `## ${markdownProse(scenario.scenario).replace(/\s+/g, " ")}`,
    "",
    ...(scenario.severity ? [`**Severity:** ${scenario.severity}`] : []),
    ...(startingPage ? [`**Start:** ${markdownProse(startingPage)}`] : []),
    `**Recorded at:** ${scenario.recordedAt}`,
    "",
    ...section("Steps (recorded by Exploro)", [
      ...(steps.first.length === 0 ? [NO_STEPS] : list(steps.first)),
      ...(steps.leftOut === 0
        ? []
        : [
            "",
            `_${steps.leftOut} steps left out; steps.md has all of them._`,
            "",
            ...list(steps.last),
          ]),
      ...(takenOver ? ["", TAKEOVER] : []),
    ]),
    ...(agentLabel(scenario)
      ? section(
          "Steps (agent's report)",
          scenario.steps.map((step, index) => `${index + 1}. ${markdownProse(step)}`),
        )
      : []),
    ...(scenario.expected
      ? section("Expected (agent's report)", [markdownProse(scenario.expected)])
      : []),
    ...(scenario.actual
      ? section("Actual (agent's report)", [markdownProse(scenario.actual)])
      : []),
    ...(scenario.note.trim() ? section("Agent's notes", [markdownProse(scenario.note)]) : []),
    ...section("Errors", [errorNote, ...(keyErrors.length ? ["", ...fenced(keyErrors)] : [])]),
    ...section(
      "Attach these files",
      attachments.map((name) => `- \`${name}\``),
    ),
  ]
    .join("\n")
    .trimEnd()}\n`;
}

// Jira reads these as formatting, macros or links.
const jiraProse = (text: string) => text.replace(/[\\{}[\]|*_^~+!-]/g, "\\$&");
/** A code block cannot hold its own closing macro. */
const jiraCode = (lines: ReadonlyArray<string>) => [
  "{noformat}",
  ...lines.map((line) => line.replaceAll("{noformat}", "{ noformat }")),
  "{noformat}",
];

export function renderJiraIssue(issue: QaIssue): string {
  const { scenario, attachments } = issue;
  const { startingPage, takenOver, keyErrors, errorNote } = facts(issue);
  const steps = shownSteps(issue.actions);
  const list = (items: typeof steps.first) =>
    items.map((step) => `${step.number}\\. ${jiraProse(step.text)}`);
  const section = (heading: string, body: ReadonlyArray<string>) => [
    `h3. ${heading}`,
    "",
    ...body,
    "",
  ];
  return `${[
    `h2. ${jiraProse(scenario.scenario).replace(/\s+/g, " ")}`,
    "",
    ...(scenario.severity ? [`*Severity:* ${scenario.severity}`] : []),
    ...(startingPage ? [`*Start:* ${jiraProse(startingPage)}`] : []),
    `*Recorded at:* ${scenario.recordedAt}`,
    "",
    ...section("Steps (recorded by Exploro)", [
      ...(steps.first.length === 0 ? [NO_STEPS] : list(steps.first)),
      ...(steps.leftOut === 0
        ? []
        : [
            "",
            `_${steps.leftOut} steps left out; steps.md has all of them._`,
            "",
            ...list(steps.last),
          ]),
      ...(takenOver ? ["", TAKEOVER] : []),
    ]),
    ...(agentLabel(scenario)
      ? section(
          "Steps (agent's report)",
          scenario.steps.map((step) => `# ${jiraProse(step)}`),
        )
      : []),
    ...(scenario.expected
      ? section("Expected (agent's report)", [jiraProse(scenario.expected)])
      : []),
    ...(scenario.actual ? section("Actual (agent's report)", [jiraProse(scenario.actual)]) : []),
    ...(scenario.note.trim() ? section("Agent's notes", [jiraProse(scenario.note)]) : []),
    ...section("Errors", [errorNote, ...(keyErrors.length ? ["", ...jiraCode(keyErrors)] : [])]),
    ...section(
      "Attach these files",
      attachments.map((name) => `* ${jiraProse(name)}`),
    ),
  ]
    .join("\n")
    .trimEnd()}\n`;
}
