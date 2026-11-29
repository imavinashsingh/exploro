import {
  currentQaScenarios,
  QA_VERDICTS,
  type QaRun,
  type QaScenario,
  type QaVerdict,
} from "@t3tools/contracts";

import type { QaActionEntry } from "./qaActionLog.ts";
import { type QaResultErrors, requestLine, resultErrors } from "./qaErrorLog.ts";

export const QA_VIDEO_FILE = "session.webm";

function verdictCounts(run: Pick<QaRun, "scenarios">): Record<QaVerdict, number> {
  const counts = Object.fromEntries(QA_VERDICTS.map((verdict) => [verdict, 0])) as Record<
    QaVerdict,
    number
  >;
  for (const scenario of currentQaScenarios(run.scenarios)) counts[scenario.verdict] += 1;
  return counts;
}

function formatVideoOffset(ms: number): string {
  const total = Math.floor(ms / 1000);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

const fileName = (path: string) => path.split(/[\\/]/).at(-1) ?? path;
const evidenceRef = (path: string) => `evidence/${fileName(path)}`;

function videoLine(run: QaRun): string {
  if (run.video) return `[${QA_VIDEO_FILE}](${evidenceRef(run.video.path)})`;
  return `video unavailable${run.videoUnavailableReason ? `: ${run.videoUnavailableReason}` : ""}`;
}

const percent = (ratio: number) => `${(ratio * 100).toFixed(2)}%`;

/** How the scenario's look compared with its baseline, in words. */
export function describeVisual(visual: NonNullable<QaScenario["visual"]>): string {
  if (visual.diffRatio === null) return "No baseline yet; this capture is now the baseline.";
  return `${percent(visual.diffRatio)} of pixels differ from the baseline (allowed ${percent(visual.threshold)}).`;
}

const visualImages = (visual: NonNullable<QaScenario["visual"]>) =>
  [
    ["Baseline", visual.baselinePath],
    ["Replay", visual.capturePath],
    ["Difference", visual.diffPath],
  ].filter((image): image is [string, string] => image[1] !== null);

/** A result's saved errors, or what an older run kept in the result itself. */
const errorsOf = (scenario: QaScenario, saved: QaResultErrors | null): QaResultErrors =>
  saved ?? {
    ...resultErrors(
      scenario.consoleErrors.map((text) => ({ timestamp: "", text })),
      scenario.failedRequests.map((request) => ({
        ...request,
        timestamp: request.timestamp ?? "",
      })),
      0,
    ),
    consoleLeftOut: Math.max(0, scenario.consoleErrorCount - scenario.consoleErrors.length),
    requestsLeftOut: Math.max(0, scenario.failedRequestCount - scenario.failedRequests.length),
  };

const timed = (timestamp: string, text: string) => (timestamp ? `${timestamp} ${text}` : text);
const consoleLines = (errors: QaResultErrors) =>
  errors.console.map((entry) => timed(entry.timestamp, entry.text.replace(/\s+/g, " ")));
const requestLines = (errors: QaResultErrors) =>
  errors.requests.map((request) => timed(request.timestamp, requestLine(request)));

/** "62 (12 earlier left out)", so a shortened list never reads as the whole one. */
const total = (shown: number, leftOut: number) =>
  leftOut === 0 ? String(shown) : `${shown + leftOut} (${leftOut} earlier left out)`;
const lostNote = (lost: number) => (lost === 0 ? null : `${lost} more errors could not be kept.`);
const ERRORS_NOTE =
  "Errors are those since the previous result. That does not show they caused it.";

function markdownScenario(scenario: QaScenario, saved: QaResultErrors | null): string {
  const errors = errorsOf(scenario, saved);
  const lines = [`### ${scenario.index + 1}. ${scenario.scenario}: ${scenario.verdict}`, ""];
  if (scenario.supersededBy !== null)
    lines.push(`> Corrected by result ${scenario.supersededBy + 1}; this one does not count.`, "");
  if (scenario.downgradeReason) lines.push(`> ${scenario.downgradeReason}`, "");
  lines.push(scenario.note, "");
  lines.push(`- **Recorded at:** ${scenario.recordedAt}`);
  if (scenario.severity) lines.push(`- **Severity:** ${scenario.severity}`);
  if (scenario.expected) lines.push(`- **Expected:** ${scenario.expected}`);
  if (scenario.actual) lines.push(`- **Actual:** ${scenario.actual}`);
  if (scenario.pageUrl) lines.push(`- **Page:** ${scenario.pageUrl}`);
  if (scenario.videoOffsetMs !== null) {
    lines.push(`- **Video:** ${formatVideoOffset(scenario.videoOffsetMs)}`);
  }
  lines.push(
    `- **Console errors:** ${total(errors.console.length, errors.consoleLeftOut)}`,
    ...consoleLines(errors).map((line) => `  - \`${line.replaceAll("`", "'")}\``),
    `- **Failed requests:** ${total(errors.requests.length, errors.requestsLeftOut)}`,
    ...requestLines(errors).map((line) => `  - \`${line.replaceAll("`", "'")}\``),
  );
  const lost = lostNote(errors.lost);
  if (lost !== null) lines.push(`- ${lost}`);
  if (scenario.screenshotAt !== null)
    lines.push(`- **Screenshot taken:** ${scenario.screenshotAt}`);
  if (scenario.steps.length > 0) {
    lines.push("", "Steps:", "", ...scenario.steps.map((step, index) => `${index + 1}. ${step}`));
  }
  if (scenario.screenshotPath) {
    lines.push("", `![${scenario.scenario}](${evidenceRef(scenario.screenshotPath)})`);
  }
  if (scenario.visual) {
    lines.push("", `**Visual:** ${describeVisual(scenario.visual)}`, "");
    for (const [label, path] of visualImages(scenario.visual))
      lines.push(`![${label}](${evidenceRef(path)})`);
  }
  return lines.join("\n");
}

const ACTIONS_NOTE = "Recorded by Exploro from the agent's browser actions.";

/** The first address the run opened, which its steps start from. */
const startingPage = (actions: ReadonlyArray<QaActionEntry>) =>
  actions.find((action) => action.description.startsWith("Open "))?.description.slice(5) ?? null;

const actionLine = (action: QaActionEntry) =>
  `${action.timestamp} ${action.error === null ? "" : "FAILED: "}${action.description}${
    action.error === null ? "" : ` (${action.error})`
  }`;

/** The results recorded right after the action at `position`, counted from 1. */
const resultsAfter = (run: QaRun, position: number) =>
  run.scenarios
    .filter((scenario) => scenario.actionCount === position)
    .map((scenario) => `Result ${scenario.index + 1} recorded: ${scenario.verdict}`);

function markdownActions(run: QaRun, actions: ReadonlyArray<QaActionEntry>): Array<string> {
  if (actions.length === 0) return [];
  const start = startingPage(actions);
  return [
    "## Browser actions",
    "",
    ACTIONS_NOTE,
    "",
    ...(start === null ? [] : [`Starting page: ${start}`, ""]),
    ...actions.flatMap((action, index) => [
      `${index + 1}. ${actionLine(action).replace(/\s+/g, " ")}`,
      ...(action.screenshot === null
        ? []
        : [`   ![After the failure](evidence/${action.screenshot})`]),
      ...resultsAfter(run, index + 1).map((result) => `   - ${result}`),
    ]),
    "",
  ];
}

const TAKEOVER_NOTE =
  "While the tester controlled the browser, their clicks and typing were not recorded, so the steps have a gap.";

/** Each takeover in words: when it ran and what failed during it. */
function takeoverLines(run: QaRun, errors: ReadonlyArray<QaResultErrors | null>) {
  return run.takeovers.map((takeover, index) => {
    const saved = errors[index] ?? null;
    return {
      title: `${takeover.startedAt} to ${takeover.endedAt ?? "an end that was not recorded"}`,
      errors: saved === null ? [] : [...consoleLines(saved), ...requestLines(saved)],
    };
  });
}

function markdownTakeovers(run: QaRun, errors: ReadonlyArray<QaResultErrors | null>) {
  if (run.takeovers.length === 0) return [];
  return [
    "## Takeovers",
    "",
    TAKEOVER_NOTE,
    "",
    ...takeoverLines(run, errors).flatMap((takeover) => [
      `- ${takeover.title}`,
      ...takeover.errors.map((line) => `  - \`${line.replaceAll("`", "'")}\``),
    ]),
    "",
  ];
}

function htmlTakeovers(run: QaRun, errors: ReadonlyArray<QaResultErrors | null>) {
  if (run.takeovers.length === 0) return "";
  const items = takeoverLines(run, errors).map(
    (takeover) =>
      `<li>${escapeHtml(takeover.title)}${
        takeover.errors.length === 0 ? "" : `<pre>${escapeHtml(takeover.errors.join("\n"))}</pre>`
      }</li>`,
  );
  return `<h2>Takeovers</h2>
<p class="note">${TAKEOVER_NOTE}</p>
<ul>${items.join("")}</ul>`;
}

function htmlActions(
  run: QaRun,
  actions: ReadonlyArray<QaActionEntry>,
  imageBase64: (path: string) => string | null,
): string {
  if (actions.length === 0) return "";
  const start = startingPage(actions);
  const items = actions.map((action, index) => {
    const data = action.screenshot === null ? null : imageBase64(action.screenshot);
    const picture =
      data === null ? "" : `<br><img alt="After the failure" src="data:image/png;base64,${data}">`;
    const results = resultsAfter(run, index + 1)
      .map((result) => `<br><strong>${escapeHtml(result)}</strong>`)
      .join("");
    return `<li>${escapeHtml(actionLine(action))}${picture}${results}</li>`;
  });
  return `<h2>Browser actions</h2>
<p class="note">${escapeHtml(ACTIONS_NOTE)}</p>
${start === null ? "" : `<p>Starting page: ${escapeHtml(start)}</p>`}
<ol>${items.join("")}</ol>`;
}

/** What the run changed in the project's notes, with old and new text. */
function noteLines(run: QaRun): Array<string> {
  const notes = run.notes;
  if (notes === null) return [];
  const described = notes.changes.map((change) => {
    const label = {
      added: "Added",
      changed: "Changed",
      removed: "Removed",
      confirmed: "Confirmed",
    }[change.kind];
    const text =
      change.kind === "changed"
        ? `${change.before} → ${change.after}`
        : (change.after ?? change.before);
    return `${label} ${change.id}: ${text}`;
  });
  return [
    ...(notes.submitted
      ? described.length === 0
        ? ["No notes changed."]
        : described
      : ["The agent did not submit what it learned, so nothing was saved from this run."]),
    ...notes.refused.map((reason) => `Not saved. ${reason}`),
    ...notes.changedOutside.map(
      (when) =>
        `The notes file was changed outside Exploro ${when === "before" ? "before" : "during"} the run.`,
    ),
  ];
}

const markdownNotes = (run: QaRun) => {
  const lines = noteLines(run);
  return lines.length === 0 ? [] : ["## App notes", "", ...lines.map((line) => `- ${line}`), ""];
};

const htmlNotes = (run: QaRun) => {
  const lines = noteLines(run);
  return lines.length === 0
    ? ""
    : `<h2>App notes</h2><ul>${lines.map((line) => `<li>${escapeHtml(line)}</li>`).join("")}</ul>`;
};

export function renderMarkdownReport(
  run: QaRun,
  errorsFor: (index: number) => QaResultErrors | null = () => null,
  actions: ReadonlyArray<QaActionEntry> = [],
  takeovers: ReadonlyArray<QaResultErrors | null> = [],
): string {
  const counts = verdictCounts(run);
  const summary = QA_VERDICTS.map((verdict) => `${verdict} ${counts[verdict]}`).join(" · ");
  return [
    `# QA report${run.site ? `: ${run.site}` : ""}`,
    "",
    ...(run.dataRow
      ? [`- **Data row ${run.dataRow.index + 1}:** ${dataRowLabel(run.dataRow)}`]
      : []),
    `- **Started:** ${run.startedAt}`,
    `- **Finished:** ${run.finishedAt ?? "not finished"}`,
    `- **Video:** ${videoLine(run)}`,
    `- **Summary:** ${summary}`,
    "",
    "## Scenarios",
    "",
    run.scenarios.length === 0
      ? "No scenarios were recorded."
      : run.scenarios
          .map((scenario) => markdownScenario(scenario, errorsFor(scenario.index)))
          .join("\n\n"),
    "",
    ERRORS_NOTE,
    "",
    ...markdownActions(run, actions),
    ...markdownTakeovers(run, takeovers),
    ...markdownNotes(run),
  ].join("\n");
}

const dataRowLabel = (row: NonNullable<QaRun["dataRow"]>) =>
  Object.entries(row.values)
    .map(([name, value]) => `${name}=${value}`)
    .join(", ");

const escapeHtml = (text: string) =>
  text.replace(
    /[&<>"']/g,
    (character) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!,
  );

const VERDICT_COLORS: Record<QaVerdict, string> = {
  PASS: "#15803d",
  FAIL: "#b91c1c",
  BLOCKED: "#b45309",
  INCONCLUSIVE: "#6b7280",
  SKIPPED: "#6b7280",
};

function htmlScenario(
  scenario: QaScenario,
  imageBase64: (path: string) => string | null,
  hasVideo: boolean,
  saved: QaResultErrors | null,
): string {
  const errors = errorsOf(scenario, saved);
  const screenshot = scenario.screenshotPath ? imageBase64(scenario.screenshotPath) : null;
  const visual = scenario.visual
    ? `<p><strong>Visual:</strong> ${escapeHtml(describeVisual(scenario.visual))}</p>
<div class="visual">${visualImages(scenario.visual)
        .map(([label, path]) => {
          const data = imageBase64(path);
          return data === null
            ? ""
            : `<figure><figcaption>${label}</figcaption><img alt="${label}" src="data:image/png;base64,${data}"></figure>`;
        })
        .join("")}</div>`
    : "";
  const requests = requestLines(errors);
  const consoleText = consoleLines(errors);
  const lost = lostNote(errors.lost);
  const facts = [
    ["Recorded at", scenario.recordedAt],
    scenario.severity ? ["Severity", scenario.severity] : null,
    scenario.expected ? ["Expected", scenario.expected] : null,
    scenario.actual ? ["Actual", scenario.actual] : null,
    scenario.pageUrl ? ["Page", scenario.pageUrl] : null,
    ["Console errors", total(errors.console.length, errors.consoleLeftOut)],
    ["Failed requests", total(errors.requests.length, errors.requestsLeftOut)],
  ].filter((fact): fact is [string, string] => fact !== null);
  const video =
    hasVideo && scenario.videoOffsetMs !== null
      ? `<p><a href="evidence/${QA_VIDEO_FILE}#t=${Math.floor(scenario.videoOffsetMs / 1000)}">Video at ${formatVideoOffset(scenario.videoOffsetMs)}</a></p>`
      : "";
  return `<section class="scenario">
<h3><span class="verdict" style="background:${VERDICT_COLORS[scenario.verdict]}">${scenario.verdict}</span> ${scenario.index + 1}. ${escapeHtml(scenario.scenario)}</h3>
${
  scenario.supersededBy === null
    ? ""
    : `<p class="note">Corrected by result ${scenario.supersededBy + 1}; this one does not count.</p>`
}
${scenario.downgradeReason ? `<p class="note">${escapeHtml(scenario.downgradeReason)}</p>` : ""}
<p>${escapeHtml(scenario.note)}</p>
<dl>${facts.map(([label, value]) => `<dt>${label}</dt><dd>${escapeHtml(value)}</dd>`).join("")}</dl>
${scenario.steps.length > 0 ? `<ol>${scenario.steps.map((step) => `<li>${escapeHtml(step)}</li>`).join("")}</ol>` : ""}
${requests.length > 0 ? `<pre>${escapeHtml(requests.join("\n"))}</pre>` : ""}
${consoleText.length > 0 ? `<pre>${escapeHtml(consoleText.join("\n"))}</pre>` : ""}
${lost === null ? "" : `<p class="note">${lost}</p>`}
${video}
${screenshot ? `<img alt="${escapeHtml(scenario.scenario)}" src="data:image/png;base64,${screenshot}">` : ""}
${visual}
</section>`;
}

/** Self-contained: screenshots are inlined, the video is the file beside the report. */
export function renderHtmlReport(
  run: QaRun,
  imageBase64: (path: string) => string | null,
  errorsFor: (index: number) => QaResultErrors | null = () => null,
  actions: ReadonlyArray<QaActionEntry> = [],
  takeovers: ReadonlyArray<QaResultErrors | null> = [],
): string {
  const counts = verdictCounts(run);
  const title = `QA report${run.site ? `: ${run.site}` : ""}`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
:root{color-scheme:light dark;--fg:#111827;--bg:#fff;--muted:#6b7280;--line:#e5e7eb}
@media (prefers-color-scheme:dark){:root{--fg:#f3f4f6;--bg:#111827;--muted:#9ca3af;--line:#374151}}
body{font:15px/1.5 system-ui,sans-serif;color:var(--fg);background:var(--bg);max-width:960px;margin:0 auto;padding:24px 16px}
.summary{display:flex;flex-wrap:wrap;gap:8px;margin:12px 0}
.summary span,.verdict{border-radius:6px;padding:2px 8px;font-weight:600;font-size:13px}
.summary span{border:1px solid var(--line)}
.verdict{color:#fff}
.scenario{border-top:1px solid var(--line);padding:16px 0}
.note{color:var(--muted);font-style:italic}
dl{display:grid;grid-template-columns:max-content 1fr;gap:2px 12px}dt{color:var(--muted)}dd{margin:0;overflow-wrap:anywhere}
img,video{max-width:100%;border:1px solid var(--line);border-radius:6px}
.visual{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:8px}figure{margin:0}figcaption{color:var(--muted);font-size:13px}
pre{white-space:pre-wrap;overflow-wrap:anywhere;font-size:13px;background:rgba(127,127,127,.12);padding:8px;border-radius:6px}
</style></head><body>
<h1>${escapeHtml(title)}</h1>
${run.dataRow ? `<p>Data row ${run.dataRow.index + 1}: ${escapeHtml(dataRowLabel(run.dataRow))}</p>` : ""}
<p>Started ${escapeHtml(run.startedAt)}${run.finishedAt ? `, finished ${escapeHtml(run.finishedAt)}` : ""}</p>
<div class="summary">${QA_VERDICTS.map((verdict) => `<span>${verdict} ${counts[verdict]}</span>`).join("")}</div>
${run.video ? `<video controls preload="metadata" src="evidence/${QA_VIDEO_FILE}"></video>` : `<p class="note">${escapeHtml(videoLine(run))}</p>`}
<h2>Scenarios</h2>
${
  run.scenarios.length === 0
    ? "<p>No scenarios were recorded.</p>"
    : run.scenarios
        .map((scenario) =>
          htmlScenario(scenario, imageBase64, run.video !== null, errorsFor(scenario.index)),
        )
        .join("\n")
}
<p class="note">${ERRORS_NOTE}</p>
${htmlActions(run, actions, imageBase64)}
${htmlTakeovers(run, takeovers)}
${htmlNotes(run)}
</body></html>
`;
}
