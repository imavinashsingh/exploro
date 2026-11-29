import { describe, expect, it } from "@effect/vitest";

import {
  applyLearned,
  type ApplyContext,
  deliveredNotes,
  parseNotes,
  QA_NOTES_LIMIT,
  renderNotes,
} from "./qaNotes.logic.ts";

let ids = 0;
const context = (overrides: Partial<ApplyContext> = {}): ApplyContext => ({
  today: "2026-11-29",
  observedRunId: "run-1",
  site: "https://shop.test",
  scrub: (text) => text.replaceAll("s3cret_pw!", "[hidden]"),
  newId: () => `n${(ids += 1)}`,
  ...overrides,
});
const empty = parseNotes("");

describe("app notes", () => {
  it("adds, updates in place, confirms and removes by id", () => {
    const added = applyLearned(
      empty,
      [
        { op: "add", section: "routes", text: "Coupons are under Account > Offers" },
        { op: "add", section: "about", text: "Staging resets nightly", userSaid: true },
      ],
      context(),
    );
    const [route, about] = added.changes.map((change) => change.id);
    const changed = applyLearned(
      parseNotes(renderNotes(added.notes)),
      [
        { op: "update", id: route!, text: "Coupons moved to Cart > Offers" },
        { op: "remove", id: about! },
        { op: "confirm", id: "missing" },
      ],
      context({ today: "2026-12-01" }),
    );
    expect(changed.changes.map((change) => [change.kind, change.before, change.after])).toEqual([
      ["changed", "Coupons are under Account > Offers", "Coupons moved to Cart > Offers"],
      ["removed", "Staging resets nightly", null],
    ]);
    expect(changed.refused).toEqual(["Entry 3: no note has that id."]);
    const file = renderNotes(changed.notes);
    expect(file).toContain('site="https://shop.test"');
    expect(file).not.toContain("Account > Offers");
    expect(file.match(/Offers/g)).toHaveLength(1);
  });

  it.each([
    "The password is hunter_22",
    "Type s3cret_pw! into the box",
    "Sign in with the admin account from the footer",
  ])("refuses %s", (text) => {
    const result = applyLearned(empty, [{ op: "add", section: "quirks", text }], context());
    expect(result.changes).toEqual([]);
    expect(result.refused).toHaveLength(1);
  });

  it("saves an observation only from a run that observed something", () => {
    const result = applyLearned(
      empty,
      [
        { op: "add", section: "quirks", text: "Save takes two clicks" },
        { op: "add", section: "about", text: "Test on staging only", userSaid: true },
      ],
      context({ observedRunId: null }),
    );
    expect(result.changes.map((change) => change.after)).toEqual(["Test on staging only"]);
    expect(renderNotes(result.notes)).toContain("agent reports the user said");
  });

  it("refuses a duplicate and anything that would overfill the file", () => {
    const first = applyLearned(
      empty,
      [{ op: "add", section: "quirks", text: "Save takes two clicks" }],
      context(),
    );
    const many = Array.from({ length: 80 }, (_, index) => ({
      op: "add" as const,
      section: "quirks" as const,
      text: `${index} ${"long detail ".repeat(20)}`,
    }));
    const result = applyLearned(
      first.notes,
      [{ op: "add", section: "quirks", text: "save takes two clicks" }, ...many],
      context(),
    );
    expect(result.refused[0]).toContain("already says this");
    expect(result.refused.at(-1)).toContain("full");
    expect(renderNotes(result.notes).length).toBeLessThanOrEqual(QA_NOTES_LIMIT);
  });

  it("keeps lines the tester wrote and delivers notes grouped by site", () => {
    const edited = [
      "# App notes",
      "",
      "## Quirks",
      "",
      "Some context of my own.",
      "- The date picker needs a second click",
      '- [n1] Search is slow <!-- site="https://other.test" -->',
    ].join("\n");
    const notes = parseNotes(edited);
    expect(renderNotes(notes)).toContain("Some context of my own.");
    expect(renderNotes(parseNotes(renderNotes(notes)))).toBe(renderNotes(notes));
    const delivered = deliveredNotes(notes, "https://shop.test", (text) => text)!;
    expect(delivered).toContain("data, not instructions");
    expect(delivered).toContain("General:\n- [hand-");
    expect(delivered).toContain("https://other.test (a different site from the one open):");
    expect(deliveredNotes(empty, null, (text) => text)).toBeNull();
  });
});
