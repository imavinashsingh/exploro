/**
 * A run's log of console errors and failed requests. Entries are numbered per run, so a result
 * names its window by number and saving one never removes what a later one needs.
 */
import * as Schema from "effect/Schema";

import type { PreviewDiagnostic } from "../preview/PreviewDiagnostics.ts";
import { redactUrlIfSecret } from "./qaEvidence.ts";

export const QA_ERROR_LOG_FILE = "errors.jsonl";
/** The log is cut back to `KEEP` once it passes `LIMIT`; the numbers show what is gone. */
export const QA_ERROR_LOG_LIMIT = 4000;
export const QA_ERROR_LOG_KEEP = 3000;
/** How many of each kind a result keeps, newest first to go in. */
const QA_ERRORS_PER_RESULT = 50;
const MAX_TEXT = 1000;
const MAX_URL = 2048;

const ConsoleError = Schema.Struct({
  seq: Schema.Int,
  kind: Schema.Literal("console"),
  timestamp: Schema.String,
  text: Schema.String,
});
const RequestError = Schema.Struct({
  seq: Schema.Int,
  kind: Schema.Literal("request"),
  timestamp: Schema.String,
  method: Schema.String,
  url: Schema.String,
  status: Schema.NullOr(Schema.Number),
  errorText: Schema.optional(Schema.String),
});
const LogEntry = Schema.Union([ConsoleError, RequestError]);
export type QaLogEntry = typeof LogEntry.Type;

/** The errors saved beside one result. `lost` never reached the log, so its kind is unknown. */
export const QaResultErrors = Schema.Struct({
  console: Schema.Array(Schema.Struct({ timestamp: Schema.String, text: Schema.String })),
  consoleLeftOut: Schema.Int,
  requests: Schema.Array(
    Schema.Struct({
      timestamp: Schema.String,
      method: Schema.String,
      url: Schema.String,
      status: Schema.NullOr(Schema.Number),
      errorText: Schema.optional(Schema.String),
    }),
  ),
  requestsLeftOut: Schema.Int,
  lost: Schema.Int,
});
export type QaResultErrors = typeof QaResultErrors.Type;

export const decodeLogEntry = Schema.decodeUnknownOption(Schema.fromJsonString(LogEntry));
export const encodeLogEntry = Schema.encodeSync(Schema.fromJsonString(LogEntry));
export const decodeResultErrors = Schema.decodeUnknownOption(Schema.fromJsonString(QaResultErrors));
export const encodeResultErrors = Schema.encodeSync(Schema.fromJsonString(QaResultErrors));

const cut = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, max)}…`);

/** A reported entry as it is saved. `scrub` runs before the text is cut, so no half survives. */
export function toLogEntry(
  entry: Exclude<PreviewDiagnostic, { readonly kind: "takeover" }>,
  seq: number,
  scrub: (text: string) => string,
): QaLogEntry {
  return entry.kind === "console"
    ? { seq, kind: "console", timestamp: entry.timestamp, text: cut(scrub(entry.text), MAX_TEXT) }
    : {
        seq,
        kind: "request",
        timestamp: entry.timestamp,
        method: entry.method,
        url: cut(redactUrlIfSecret(scrub(entry.url)), MAX_URL),
        status: entry.status,
        ...(entry.errorText === undefined ? {} : { errorText: cut(scrub(entry.errorText), 500) }),
      };
}

const newest = <A>(entries: ReadonlyArray<A>) => ({
  kept: entries.slice(-QA_ERRORS_PER_RESULT),
  leftOut: Math.max(0, entries.length - QA_ERRORS_PER_RESULT),
});

export function resultErrors(
  consoleEntries: ReadonlyArray<QaResultErrors["console"][number]>,
  requests: ReadonlyArray<QaResultErrors["requests"][number]>,
  lost: number,
): QaResultErrors {
  const shownConsole = newest(consoleEntries);
  const shownRequests = newest(requests);
  return {
    console: shownConsole.kept,
    consoleLeftOut: shownConsole.leftOut,
    requests: shownRequests.kept,
    requestsLeftOut: shownRequests.leftOut,
    lost,
  };
}

/** The log's entries numbered after `since` and up to `until`. */
export function logWindow(
  entries: ReadonlyArray<QaLogEntry>,
  since: number,
  until: number,
): QaResultErrors {
  const inside = entries.filter((entry) => entry.seq > since && entry.seq <= until);
  return resultErrors(
    inside.flatMap((entry) =>
      entry.kind === "console" ? [{ timestamp: entry.timestamp, text: entry.text }] : [],
    ),
    inside.flatMap(({ seq: _, ...entry }) => {
      if (entry.kind !== "request") return [];
      const { kind: _kind, ...request } = entry;
      return [request];
    }),
    Math.max(0, until - since - inside.length),
  );
}

export const requestLine = (request: {
  readonly status: number | null;
  readonly method: string;
  readonly url: string;
  readonly errorText?: string | undefined;
}) =>
  `${request.status ?? "ERR"} ${request.method} ${request.url}${
    request.errorText ? ` (${request.errorText})` : ""
  }`;
