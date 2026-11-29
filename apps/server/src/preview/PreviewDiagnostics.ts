/**
 * Console errors and failed requests as tabs report them. A tab's own buffers keep only the
 * newest entries, successful requests included, so evidence cannot rely on them.
 */
import type { ThreadId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import type * as Scope from "effect/Scope";

export type PreviewDiagnostic =
  | {
      readonly kind: "console";
      readonly timestamp: string;
      readonly text: string;
    }
  | {
      readonly kind: "request";
      readonly timestamp: string;
      readonly method: string;
      readonly url: string;
      readonly status: number | null;
      readonly errorText?: string;
    }
  /** The tester took or released control of an agent's tab. */
  | {
      readonly kind: "takeover";
      readonly timestamp: string;
      readonly tabId: string;
      readonly controlled: boolean;
    };

/** How many entries wait per thread for a reader; older ones are counted as lost. */
const PENDING_DIAGNOSTIC_LIMIT = 1000;

export class PreviewDiagnostics extends Context.Service<
  PreviewDiagnostics,
  {
    /** Called from browser event listeners, so it never waits. */
    readonly report: (threadId: ThreadId, entry: PreviewDiagnostic) => void;
    /** Removes and returns what waits for the thread, with how many were lost before it. */
    /** Whether a takeover change waits to be read. */
    readonly hasTakeover: (threadId: ThreadId) => boolean;
    readonly take: (threadId: ThreadId) => {
      readonly entries: ReadonlyArray<PreviewDiagnostic>;
      readonly lost: number;
    };
    /** A thread's id when it gets its first waiting entry, and with each takeover change. */
    readonly arrivals: Effect.Effect<PubSub.Subscription<ThreadId>, never, Scope.Scope>;
  }
>()("t3/preview/PreviewDiagnostics") {}

const make = Effect.gen(function* () {
  const arrivals = yield* PubSub.unbounded<ThreadId>();
  const pending = new Map<ThreadId, { entries: Array<PreviewDiagnostic>; lost: number }>();

  return PreviewDiagnostics.of({
    report: (threadId, entry) => {
      const waiting = pending.get(threadId);
      if (waiting === undefined) {
        pending.set(threadId, { entries: [entry], lost: 0 });
        PubSub.publishUnsafe(arrivals, threadId);
        return;
      }
      waiting.entries.push(entry);
      // A takeover must be read even while earlier errors still wait for a run.
      if (entry.kind === "takeover") PubSub.publishUnsafe(arrivals, threadId);
      if (waiting.entries.length > PENDING_DIAGNOSTIC_LIMIT) {
        waiting.entries.shift();
        waiting.lost += 1;
      }
    },
    hasTakeover: (threadId) =>
      pending.get(threadId)?.entries.some((entry) => entry.kind === "takeover") ?? false,
    take: (threadId) => {
      const waiting = pending.get(threadId) ?? { entries: [], lost: 0 };
      pending.delete(threadId);
      return waiting;
    },
    arrivals: PubSub.subscribe(arrivals),
  });
});

export const layer = Layer.effect(PreviewDiagnostics, make);
