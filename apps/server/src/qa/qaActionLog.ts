/**
 * Every browser action the agent took in a run, failed ones too, for reports. The replay's step
 * log is separate and holds only what a replay can repeat.
 */
import * as Schema from "effect/Schema";

export const QA_ACTION_LOG_FILE = "actions.jsonl";
export const QA_MAX_FAILURE_SCREENSHOTS = 30;

export const QaActionEntry = Schema.Struct({
  timestamp: Schema.String,
  description: Schema.String,
  /** Why the action failed; null when it worked. */
  error: Schema.NullOr(Schema.String),
  /** The file in the run's evidence folder showing the page after a failure. */
  screenshot: Schema.NullOr(Schema.String),
});
export type QaActionEntry = typeof QaActionEntry.Type;

export const decodeActionEntry = Schema.decodeUnknownOption(Schema.fromJsonString(QaActionEntry));
export const encodeActionEntry = Schema.encodeSync(Schema.fromJsonString(QaActionEntry));

// A password typed as plain text may match no known secret, so such fields are never quoted.
const SECRET_FIELD = /passw|passcode|passphrase|\bpwd\b|\botp\b|one.time|\bpin\b|\bcvv\b|\bcode\b/i;

const text = (value: unknown) => (typeof value === "string" && value !== "" ? value : null);

/** The element an action named, or a clear mark that it named none. */
function targetOf(input: Readonly<Record<string, unknown>>, recorded: string | null) {
  if (recorded !== null) return recorded;
  const named = text(input.locator) ?? text(input.selector);
  if (named !== null) return named;
  if (typeof input.x === "number" && typeof input.y === "number")
    return `the point ${input.x}, ${input.y}`;
  return "an unnamed element";
}

/** One action in words. `recorded` is the durable name the browser gave its target. */
export function describeAction(
  action: string,
  input: Readonly<Record<string, unknown>>,
  recorded: string | null = null,
): string {
  const target = targetOf(input, recorded);
  switch (action) {
    case "open":
    case "navigate":
      return `Open ${text(input.url) ?? "a page"}`;
    case "click":
      return `Click ${target}`;
    case "hover":
      return `Hover over ${target}`;
    case "type": {
      const value =
        input.secretRef !== undefined || SECRET_FIELD.test(target)
          ? "[hidden]"
          : JSON.stringify(text(input.text) ?? "");
      return `Type ${value} into ${target}`;
    }
    case "select":
      return `Select ${JSON.stringify(input.values ?? [])} in ${target}`;
    case "press":
      return `Press ${[...(Array.isArray(input.modifiers) ? input.modifiers : []), text(input.key) ?? "a key"].join("+")}`;
    case "scroll":
      return `Scroll ${target}`;
    case "waitFor": {
      const wanted = text(input.text) ?? text(input.urlIncludes);
      return wanted === null ? `Wait for ${target}` : `Wait for ${JSON.stringify(wanted)}`;
    }
    default:
      return `${action} ${target}`;
  }
}
