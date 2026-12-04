// What the QA tools tell the agent. Every later model request resends a reply, so these leave out
// what the agent sent itself and what only the saved run and the UI need.
import {
  currentQaScenarios,
  NonNegativeInt,
  QaFailedRequest,
  QaNoteChange,
  type QaRun,
  QaRunId,
  type QaRunNotes,
  type QaScenario,
  QaVerdict,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

const DroppedCheck = Schema.Struct({ check: Schema.String, reason: Schema.String });
type DroppedCheck = typeof DroppedCheck.Type;

export const QaEvidenceReply = Schema.Struct({
  /** What `supersedes` takes to correct this result. */
  index: NonNegativeInt,
  verdict: QaVerdict,
  requestedVerdict: Schema.optional(QaVerdict),
  downgradeReason: Schema.optional(Schema.String),
  droppedChecks: Schema.Array(DroppedCheck),
  consoleErrorCount: Schema.optional(NonNegativeInt),
  consoleErrors: Schema.optional(Schema.Array(Schema.String)),
  failedRequestCount: Schema.optional(NonNegativeInt),
  failedRequests: Schema.optional(Schema.Array(QaFailedRequest)),
});
export type QaEvidenceReply = typeof QaEvidenceReply.Type;

export const evidenceReply = (
  scenario: QaScenario,
  droppedChecks: ReadonlyArray<DroppedCheck>,
): QaEvidenceReply => ({
  index: scenario.index,
  verdict: scenario.verdict,
  ...(scenario.requestedVerdict === undefined
    ? {}
    : { requestedVerdict: scenario.requestedVerdict }),
  ...(scenario.downgradeReason === undefined ? {} : { downgradeReason: scenario.downgradeReason }),
  droppedChecks,
  ...(scenario.consoleErrorCount === 0
    ? {}
    : {
        consoleErrorCount: scenario.consoleErrorCount,
        consoleErrors: scenario.consoleErrors,
      }),
  ...(scenario.failedRequestCount === 0
    ? {}
    : {
        failedRequestCount: scenario.failedRequestCount,
        failedRequests: scenario.failedRequests,
      }),
});

export const QaFinishReply = Schema.Struct({
  run: Schema.NullOr(
    Schema.Struct({
      runId: QaRunId,
      dir: Schema.String,
      reportMarkdownPath: Schema.NullOr(Schema.String),
      reportHtmlPath: Schema.NullOr(Schema.String),
      videoUnavailableReason: Schema.NullOr(Schema.String),
      /** Counted without the results a later one corrected. */
      totals: Schema.Record(QaVerdict, NonNegativeInt),
      notPassed: Schema.Array(
        Schema.Struct({ index: NonNegativeInt, scenario: Schema.String, verdict: QaVerdict }),
      ),
    }),
  ),
  notes: Schema.Struct({
    changes: Schema.Array(
      Schema.Struct({ kind: QaNoteChange.fields.kind, id: QaNoteChange.fields.id }),
    ),
    refused: Schema.Array(Schema.String),
  }),
});
export type QaFinishReply = typeof QaFinishReply.Type;

const summarize = (run: QaRun): NonNullable<QaFinishReply["run"]> => {
  const results = currentQaScenarios(run.scenarios);
  const count = (verdict: QaVerdict) =>
    results.filter((result) => result.verdict === verdict).length;
  return {
    runId: run.runId,
    dir: run.dir,
    reportMarkdownPath: run.reportMarkdownPath,
    reportHtmlPath: run.reportHtmlPath,
    videoUnavailableReason: run.videoUnavailableReason,
    totals: {
      PASS: count("PASS"),
      FAIL: count("FAIL"),
      BLOCKED: count("BLOCKED"),
      INCONCLUSIVE: count("INCONCLUSIVE"),
      SKIPPED: count("SKIPPED"),
    },
    notPassed: results
      .filter((result) => result.verdict !== "PASS")
      .map(({ index, scenario, verdict }) => ({ index, scenario, verdict })),
  };
};

export const finishReply = (
  run: QaRun | null,
  notes: Pick<QaRunNotes, "changes" | "refused">,
): QaFinishReply => ({
  run: run === null ? null : summarize(run),
  notes: {
    changes: notes.changes.map(({ kind, id }) => ({ kind, id })),
    refused: notes.refused,
  },
});
