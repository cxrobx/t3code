import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { sideChatActivityByParent, sideChatTriageLift } from "./sideChatActivityModel";

const NOW = Date.parse("2026-12-19T12:00:00.000Z");
const at = (minutesAgo: number) => DateTime.makeUnsafe(NOW - minutesAgo * 60_000);
const parentId = ThreadId.make("parent");

function shell(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id: ThreadId.make(id),
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: ThreadId.make(id) },
    archivedAt: null,
    deletedAt: null,
    status: "idle",
    pendingRuntimeRequest: null,
    latestRunCompletedAt: null,
    lastVisitedAt: at(120),
    updatedAt: at(60),
    ...overrides,
  } as Parameters<typeof sideChatActivityByParent>[0][number];
}

const sideChat = (id: string, overrides: Record<string, unknown>) =>
  shell(id, {
    lineage: {
      parentThreadId: parentId,
      relationshipToParent: "fork",
      rootThreadId: parentId,
      sideChat: true,
    },
    lastVisitedAt: null,
    ...overrides,
  });

describe("sideChatActivityByParent", () => {
  it("shows a running side chat as working on its parent", () => {
    const result = sideChatActivityByParent(
      [shell("parent"), sideChat("a", { status: "running" })],
      NOW,
    );
    expect(result.get(parentId)?.activity).toBe("working");
  });

  it("shows a result finished after the parent's last visit as done, and clears once opened", () => {
    const finished = { status: "completed", latestRunCompletedAt: at(10) };
    expect(
      sideChatActivityByParent([shell("parent"), sideChat("a", finished)], NOW).get(parentId)
        ?.activity,
    ).toBe("done");
    expect(
      sideChatActivityByParent(
        [shell("parent"), sideChat("a", { ...finished, lastVisitedAt: at(5) })],
        NOW,
      ).size,
    ).toBe(0);
    expect(
      sideChatActivityByParent(
        [shell("parent", { lastVisitedAt: at(5) }), sideChat("a", finished)],
        NOW,
      ).size,
    ).toBe(0);
  });

  it("ignores old, stopped and quiet results", () => {
    const threads = [
      shell("parent"),
      sideChat("old", { status: "completed", latestRunCompletedAt: at(5 * 24 * 60) }),
      sideChat("stopped", {
        status: "completed",
        latestRunCompletedAt: at(1),
        latestRunStopRequested: true,
      }),
      sideChat("quiet", { status: "completed", latestRunCompletedAt: at(1), latestRunQuiet: true }),
    ];
    expect(sideChatActivityByParent(threads, NOW).size).toBe(0);
  });

  it("ranks a question over work over an unread result", () => {
    const threads = [
      shell("parent"),
      sideChat("done", { status: "completed", latestRunCompletedAt: at(1) }),
      sideChat("working", { status: "running" }),
    ];
    expect(sideChatActivityByParent(threads, NOW).get(parentId)?.activity).toBe("working");
    const asking = sideChat("asking", {
      status: "waiting",
      pendingRuntimeRequest: { id: "r", kind: "user_input", createdAt: at(1) },
    });
    expect(sideChatActivityByParent([...threads, asking], NOW).get(parentId)?.activity).toBe(
      "input",
    );
  });
});

describe("sideChatTriageLift", () => {
  const entry = { activity: "working", at: "2026-12-19T11:59:00.000Z" } as const;

  it("takes a snoozed parent out of Snoozed", () => {
    expect(
      sideChatTriageLift(
        { settledOverride: null, snoozedUntil: "2026-12-21T12:00:00.000Z" },
        entry,
        NOW,
      ),
    ).toEqual({ snoozedUntil: null, snoozedAt: null });
  });

  it("takes a settled parent out of Settled", () => {
    expect(
      sideChatTriageLift({ settledOverride: "settled", snoozedUntil: null }, entry, NOW),
    ).toEqual({ settledOverride: null, settledAt: null, unsettledAt: entry.at });
  });
});
