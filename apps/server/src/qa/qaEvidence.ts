import {
  type PreviewAutomationActionEvent,
  type PreviewAutomationConsoleEntry,
  type PreviewAutomationNetworkEntry,
  type QaCheck,
  type QaEvidenceRecordInput,
  type QaFailedRequest,
  type QaVerdict,
} from "@t3tools/contracts";

import { toSafeThreadAttachmentSegment } from "../attachmentStore.ts";
import { redactValues } from "./qaReplay.ts";
import type { QaPageCapture } from "./QaRuns.ts";

export const QA_MAX_SCENARIOS_PER_RUN = 200;
export const QA_MAX_SCREENSHOT_BYTES = 10 * 1024 * 1024;
export const QA_MAX_LOG_ENTRIES = 500;
/** The folder under `qa-runs/` that holds a thread's runs. */
export const qaThreadFolder = (threadId: string) =>
  toSafeThreadAttachmentSegment(threadId) ?? "_unknown";

const MAX_LOG_TEXT_CHARS = 4000;
const MAX_SUMMARY_ITEMS = 5;

const REDACTED = "REDACTED";
const SENSITIVE_PARAM =
  /token|secret|passw|pwd|api[-_]?key|^key$|^auth|credential|session|^sid$|^sig$|signature|^code$|jwt|cookie/i;
const BEARER = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi;
const HEADER_VALUE =
  /\b(authorization|proxy-authorization|cookie|set-cookie)(\s*[:=]\s*)[^\n\r;,]+/gi;

const cut = (text: string, max = MAX_LOG_TEXT_CHARS) =>
  text.length <= max ? text : `${text.slice(0, max)}…`;

export function redactText(text: string): string {
  return text
    .replace(BEARER, (_match, scheme: string) => `${scheme} ${REDACTED}`)
    .replace(
      HEADER_VALUE,
      (_match, name: string, separator: string) => `${name}${separator}${REDACTED}`,
    );
}

function redactParams(params: URLSearchParams): boolean {
  let changed = false;
  for (const name of new Set(params.keys())) {
    if (SENSITIVE_PARAM.test(name)) {
      params.set(name, REDACTED);
      changed = true;
    }
  }
  return changed;
}

/** Removes credentials a URL can carry: user info, and sensitive query or fragment parameters. */
export function redactUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return redactText(raw);
  }
  if (url.username || url.password) {
    url.username = "";
    url.password = "";
  }
  if (redactParams(url.searchParams)) url.search = url.searchParams.toString();
  if (url.hash.includes("=")) {
    const fragment = new URLSearchParams(url.hash.slice(1));
    if (redactParams(fragment)) url.hash = fragment.toString();
  }
  return url.toString();
}

const URL_IN_TEXT = /https?:\/\/[^\s<>"'`)\]]+/g;

/** `redactUrl` also normalizes, so the original is kept unless there was something to remove. */
export function redactUrlIfSecret(url: string): string {
  const redacted = redactUrl(url);
  return redacted.includes(REDACTED) || /\/\/[^/?#]*@/.test(url) ? redacted : url;
}

/** Removes the thread's passwords, also as a URL encodes them, and secrets in headers and URLs. */
export function scrubber(secrets: ReadonlyArray<string>): (text: string) => string {
  const forms = [
    ...new Set(
      secrets.flatMap((secret) => [
        secret,
        encodeURIComponent(secret),
        new URLSearchParams({ v: secret }).toString().slice(2),
      ]),
    ),
  ].sort((left, right) => right.length - left.length);
  // Addresses go first: the `]` in `[hidden]` would end the match before a later parameter.
  return (text) => redactText(redactValues(text.replace(URL_IN_TEXT, redactUrlIfSecret), forms));
}

/**
 * Everything a verdict saves, cleaned before it reaches disk. A check that holds a secret is
 * left out, because a rewritten check could not be replayed. Screenshots are not covered.
 */
export function scrubEvidence(
  input: QaEvidenceRecordInput,
  page: QaPageCapture,
  checks: ReadonlyArray<QaCheck>,
  secrets: ReadonlyArray<string>,
) {
  const scrub = scrubber(secrets);
  const optional = (text: string | undefined) => (text === undefined ? undefined : scrub(text));
  const expected = optional(input.expected);
  const actual = optional(input.actual);
  return {
    input: {
      ...input,
      scenario: scrub(input.scenario),
      note: scrub(input.note),
      ...(expected === undefined ? {} : { expected }),
      ...(actual === undefined ? {} : { actual }),
      ...(input.steps === undefined ? {} : { steps: input.steps.map(scrub) }),
    },
    page: {
      ...page,
      url: page.url === null ? null : scrub(page.url),
      title: page.title === null ? null : scrub(page.title),
      consoleEntries: page.consoleEntries.map((entry) => ({
        ...entry,
        text: scrub(entry.text),
        ...(entry.source === undefined ? {} : { source: scrub(entry.source) }),
      })),
      networkEntries: page.networkEntries.map((entry) => ({
        ...entry,
        url: scrub(entry.url),
        ...(entry.errorText === undefined ? {} : { errorText: scrub(entry.errorText) }),
      })),
    },
    checks: checks.filter((check) => {
      const text = JSON.stringify(check);
      return scrub(text) === text;
    }),
  };
}

/** Picks known fields only, so headers or bodies a future host adds never reach disk. */
export function sanitizeConsoleEntries(entries: ReadonlyArray<PreviewAutomationConsoleEntry>) {
  return entries.slice(-QA_MAX_LOG_ENTRIES).map((entry) => ({
    level: entry.level,
    text: cut(redactText(entry.text)),
    timestamp: entry.timestamp,
    ...(entry.source === undefined ? {} : { source: cut(redactUrl(entry.source), 2048) }),
  }));
}

export function sanitizeNetworkEntries(entries: ReadonlyArray<PreviewAutomationNetworkEntry>) {
  return entries.slice(-QA_MAX_LOG_ENTRIES).map((entry) => ({
    url: cut(redactUrl(entry.url), 2048),
    method: entry.method,
    status: entry.status,
    failed: entry.failed,
    ...(entry.errorText === undefined ? {} : { errorText: cut(redactText(entry.errorText), 500) }),
    timestamp: entry.timestamp,
  }));
}

const isConsoleError = (entry: { readonly level: string }) => /^(error|assert)$/i.test(entry.level);
const isFailedRequest = (entry: { readonly failed: boolean; readonly status: number | null }) =>
  entry.failed || (entry.status !== null && entry.status >= 400);

// An unparseable timestamp counts as new: better a stale error than a hidden one.
const after = (since: string | null) => (timestamp: string) =>
  since === null || !(Date.parse(timestamp) <= Date.parse(since));

/** The errors in a tab's own buffers after `since`, for a browser that reports none itself. */
export function snapshotErrors(
  consoleEntries: ReturnType<typeof sanitizeConsoleEntries>,
  networkEntries: ReturnType<typeof sanitizeNetworkEntries>,
  since: string | null,
) {
  const isNew = after(since);
  return {
    console: consoleEntries
      .filter((entry) => isConsoleError(entry) && isNew(entry.timestamp))
      .map((entry) => ({ timestamp: entry.timestamp, text: cut(entry.text, 1000) })),
    requests: networkEntries
      .filter((entry) => isFailedRequest(entry) && isNew(entry.timestamp))
      .map(({ failed: _, ...entry }) => entry),
  };
}

/** The counts and the newest few a result shows without reading its errors file. */
export function summarizeErrors(errors: {
  readonly console: ReadonlyArray<{ readonly text: string }>;
  readonly consoleLeftOut: number;
  readonly requests: ReadonlyArray<QaFailedRequest>;
  readonly requestsLeftOut: number;
}) {
  return {
    consoleErrorCount: errors.console.length + errors.consoleLeftOut,
    failedRequestCount: errors.requests.length + errors.requestsLeftOut,
    consoleErrors: errors.console.slice(-MAX_SUMMARY_ITEMS).map((entry) => cut(entry.text, 300)),
    failedRequests: errors.requests.slice(-MAX_SUMMARY_ITEMS),
  };
}

/** A PASS or FAIL must be backed by a screenshot; without one it can only be INCONCLUSIVE. */
export function resolveVerdict(
  requested: QaVerdict,
  hasScreenshot: boolean,
): { readonly verdict: QaVerdict; readonly downgradeReason?: string } {
  if ((requested === "PASS" || requested === "FAIL") && !hasScreenshot) {
    return {
      verdict: "INCONCLUSIVE",
      downgradeReason: `Recorded as ${requested}, but no screenshot could be captured as evidence.`,
    };
  }
  return { verdict: requested };
}

export function stepsFor(
  input: Pick<QaEvidenceRecordInput, "steps">,
  timeline: ReadonlyArray<PreviewAutomationActionEvent>,
  since: string | null,
): ReadonlyArray<string> {
  if (input.steps !== undefined && input.steps.length > 0)
    return input.steps.map((step) => redactText(step));
  const isNew = after(since);
  return timeline
    .filter((event) => isNew(event.startedAt))
    .slice(-20)
    .map((event) => `${event.action}${event.status === "succeeded" ? "" : ` (${event.status})`}`);
}

export function scenarioFileStem(index: number, scenario: string): string {
  const slug =
    scenario
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48)
      .replace(/-+$/g, "") || "scenario";
  return `${String(index + 1).padStart(2, "0")}-${slug}`;
}
