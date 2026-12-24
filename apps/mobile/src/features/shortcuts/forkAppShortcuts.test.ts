import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  buildForkShortcutActions,
  createDebouncedShortcutPublisher,
  forkSupportsAppShortcuts,
  maxDynamicShortcutCount,
  NEW_WINDOW_SHORTCUT_ID,
  sameNeedsYouShortcuts,
  selectNeedsYouThreadShortcuts,
  type NeedsYouThreadInput,
  type NeedsYouThreadShortcut,
} from "../../fork/appShortcutsModel";
import type { SideChatActivityEntry } from "../../fork/sideChatActivityModel";
import type { RecentThreadShortcut } from "../../persistence/imperative";
import { shortcutHref } from "./appShortcuts";

const NOW = "2026-12-20T12:00:00.000Z";

function makeThread(id: string, overrides: Partial<NeedsYouThreadInput> = {}): NeedsYouThreadInput {
  return {
    environmentId: EnvironmentId.make("env-1"),
    id: ThreadId.make(id),
    title: `Thread ${id}`,
    updatedAt: "2026-12-20T11:00:00.000Z",
    archivedAt: null,
    deletedAt: null,
    settledOverride: null,
    snoozedUntil: null,
    snoozedAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    pendingUserInputAt: null,
    pendingSubagentRequest: null,
    pendingGuestMessageCount: 0,
    pendingBackgroundTasks: [],
    latestRun: null,
    latestUserMessageAt: null,
    lastVisitedAt: "2026-12-20T10:00:00.000Z",
    runtime: null,
    blockedOnThreadWait: false,
    connectionPhase: undefined,
    remoteWorking: false,
    source: undefined,
    ...overrides,
  };
}

function makeRun(
  status: "completed" | "failed" | "interrupted" | "running",
  completedAt: string | null = "2026-12-20T11:30:00.000Z",
) {
  return {
    runId: RunId.make("run-1"),
    status,
    requestedAt: "2026-12-20T11:00:00.000Z",
    startedAt: "2026-12-20T11:01:00.000Z",
    completedAt,
    assistantMessageId: null,
  };
}

function makeRuntime(
  status: "running" | "failed" | "completed" | "preparing",
  extra: { readonly lastErrorClass?: "usage_limit" | null } = {},
) {
  return {
    status,
    activeRunId: status === "running" ? RunId.make("run-1") : null,
    providerInstanceId: ProviderInstanceId.make("prov-1"),
    providerName: "Claude",
    lastError: status === "failed" ? "boom" : null,
    lastErrorClass: extra.lastErrorClass ?? null,
    updatedAt: "2026-12-20T11:30:00.000Z",
  };
}

function recent(
  threadId: string,
  title = `Recent ${threadId}`,
  environmentId = "env-1",
): RecentThreadShortcut {
  return { environmentId, threadId, title };
}

function needs(
  threadId: string,
  reason: NeedsYouThreadShortcut["reason"],
  at: string,
  title = `Needs ${threadId}`,
  environmentId = "env-1",
): NeedsYouThreadShortcut {
  return { environmentId, threadId, title, reason, at };
}

describe("selectNeedsYouThreadShortcuts", () => {
  it("derives approval, question, failed, and finished from the shared row status and side-chat activity", () => {
    const threads = [
      makeThread("working", { runtime: makeRuntime("running") }),
      makeThread("read-done", {
        latestRun: makeRun("completed", "2026-12-20T10:00:00.000Z"),
        lastVisitedAt: "2026-12-20T10:05:00.000Z",
      }),
      makeThread("finished-older", {
        latestRun: makeRun("completed", "2026-12-20T11:10:00.000Z"),
      }),
      makeThread("finished-side-chat", {
        settledOverride: "settled",
      }),
      makeThread("failed-unseen", {
        runtime: makeRuntime("failed"),
        latestRun: makeRun("failed", "2026-12-20T11:20:00.000Z"),
      }),
      makeThread("failed-seen", {
        runtime: makeRuntime("failed"),
        latestRun: makeRun("failed", "2026-12-20T09:00:00.000Z"),
        lastVisitedAt: "2026-12-20T10:00:00.000Z",
      }),
      makeThread("limited-unseen", {
        runtime: makeRuntime("failed", { lastErrorClass: "usage_limit" }),
        latestRun: makeRun("failed", "2026-12-20T11:25:00.000Z"),
      }),
      makeThread("question-own", {
        hasPendingUserInput: true,
        pendingUserInputAt: "2026-12-20T11:15:00.000Z",
      }),
      makeThread("question-subagent", {
        pendingSubagentRequest: "user_input",
        updatedAt: "2026-12-20T11:18:00.000Z",
      }),
      makeThread("approval-own", {
        hasPendingApprovals: true,
        updatedAt: "2026-12-20T11:05:00.000Z",
      }),
      makeThread("approval-child", {
        pendingSubagentRequest: "approval",
        updatedAt: "2026-12-20T11:40:00.000Z",
      }),
      makeThread("settled-finished", {
        settledOverride: "settled",
        latestRun: makeRun("completed", "2026-12-20T11:50:00.000Z"),
      }),
      makeThread("snoozed-finished", {
        snoozedUntil: "2026-12-20T15:00:00.000Z",
        snoozedAt: "2026-12-20T10:30:00.000Z",
        latestRun: makeRun("completed", "2026-12-20T11:50:00.000Z"),
      }),
      makeThread("snoozed-question", {
        hasPendingUserInput: true,
        pendingUserInputAt: "2026-12-20T10:00:00.000Z",
        snoozedAt: "2026-12-20T10:30:00.000Z",
        snoozedUntil: "2026-12-20T15:00:00.000Z",
      }),
      makeThread("quiet-finished", {
        latestRun: makeRun("completed", "2026-12-20T11:55:00.000Z"),
        source: { pendingRuntimeRequest: null, latestRunQuiet: true },
      }),
      makeThread("interrupted", {
        latestRun: makeRun("interrupted", "2026-12-20T11:55:00.000Z"),
      }),
      makeThread("archived", {
        hasPendingApprovals: true,
        archivedAt: "2026-12-20T11:00:00.000Z",
      }),
    ];

    const sideChatActivity = new Map<string, SideChatActivityEntry>([
      ["env-1:finished-side-chat", { activity: "done", at: "2026-12-20T11:45:00.000Z" }],
    ]);

    const result = selectNeedsYouThreadShortcuts(threads, sideChatActivity, NOW);

    expect(result.map((item) => [item.threadId, item.reason])).toEqual([
      ["approval-child", "approval"],
      ["approval-own", "approval"],
      ["question-subagent", "question"],
      ["question-own", "question"],
      ["limited-unseen", "failed"],
      ["failed-unseen", "failed"],
      ["finished-side-chat", "finished"],
      ["finished-older", "finished"],
    ]);
  });

  it("ignores timestamp-only ticks when comparing ordered needs-you snapshots", () => {
    const before = [needs("a", "approval", "2026-12-20T11:00:00.000Z")];
    const ticked = [needs("a", "approval", "2026-12-20T11:00:05.000Z")];
    const reordered = [
      needs("b", "approval", "2026-12-20T11:01:00.000Z"),
      needs("a", "approval", "2026-12-20T11:00:05.000Z"),
    ];
    expect(sameNeedsYouShortcuts(before, ticked)).toBe(true);
    expect(sameNeedsYouShortcuts(before, reordered)).toBe(false);
  });
});

describe("buildForkShortcutActions", () => {
  it("puts needs-you threads first by urgency then recency, fills with recents, and puts New task last", () => {
    const actions = buildForkShortcutActions({
      platformOs: "android",
      needsYou: [
        needs("done-1", "finished", "2026-12-20T11:59:00.000Z", "Deploy build"),
        needs("ask-1", "question", "2026-12-20T11:00:00.000Z", "Schema choice"),
      ],
      recents: [recent("r-1", "Refactor parser"), recent("r-2", "Old thread")],
    });

    expect(
      actions.map((a) => ({
        title: a.title,
        subtitle: a.subtitle,
        href: a.params?.href,
        icon: a.icon,
      })),
    ).toEqual([
      {
        title: "Schema choice",
        subtitle: "Question",
        href: "/threads/env-1/ask-1",
        icon: "shortcut_icon",
      },
      {
        title: "Deploy build",
        subtitle: "Finished",
        href: "/threads/env-1/done-1",
        icon: "shortcut_icon",
      },
      {
        title: "Refactor parser",
        subtitle: undefined,
        href: "/threads/env-1/r-1",
        icon: "shortcut_icon",
      },
      {
        title: "New task",
        subtitle: undefined,
        href: "/new",
        icon: "shortcut_icon",
      },
    ]);
  });

  it("deduplicates threads that appear in both needs-you and recents", () => {
    const actions = buildForkShortcutActions({
      platformOs: "android",
      needsYou: [needs("shared", "approval", "2026-12-20T11:00:00.000Z", "Approve migration")],
      recents: [
        recent("shared", "Approve migration"),
        recent("r-1", "Recent one"),
        recent("r-1", "Recent one duplicate"),
        recent("r-2", "Recent two"),
      ],
    });

    expect(actions.map((a) => [a.params?.href, a.subtitle])).toEqual([
      ["/threads/env-1/shared", "Needs approval"],
      ["/threads/env-1/r-1", undefined],
      ["/threads/env-1/r-2", undefined],
      ["/new", undefined],
    ]);
  });

  it("sets exact subtitles for all four reasons and SF Symbol icons on iOS", () => {
    const actions = buildForkShortcutActions({
      platformOs: "ios",
      maxDynamicItems: 5,
      needsYou: [
        needs("t-1", "approval", "2026-12-20T11:00:00.000Z", "Approval thread"),
        needs("t-2", "question", "2026-12-20T11:00:00.000Z", "Question thread"),
        needs("t-3", "failed", "2026-12-20T11:00:00.000Z", "Failed thread"),
        needs("t-4", "finished", "2026-12-20T11:00:00.000Z", "   "),
      ],
      recents: [],
    });

    expect(actions.map((a) => [a.title, a.subtitle, a.icon])).toEqual([
      ["Approval thread", "Needs approval", "symbol:exclamationmark.shield.fill"],
      ["Question thread", "Question", "symbol:questionmark.circle.fill"],
      ["Failed thread", "Failed", "symbol:exclamationmark.circle.fill"],
      ["Thread", "Finished", "symbol:checkmark.circle.fill"],
      ["New task", undefined, "symbol:square.and.pencil"],
    ]);
  });

  it("caps both platforms at 4; on iOS threads that need Chris push out New Window first", () => {
    expect(forkSupportsAppShortcuts("ios")).toBe(true);
    expect(forkSupportsAppShortcuts("android")).toBe(true);
    expect(forkSupportsAppShortcuts("web")).toBe(false);
    expect(maxDynamicShortcutCount("ios")).toBe(4);
    expect(maxDynamicShortcutCount("android")).toBe(4);

    const manyNeeds = [
      needs("a", "approval", "2026-12-20T11:03:00.000Z", "First"),
      needs("b", "question", "2026-12-20T11:02:00.000Z", "Second"),
      needs("c", "failed", "2026-12-20T11:01:00.000Z", "Third"),
      needs("d", "finished", "2026-12-20T11:00:00.000Z", "Fourth"),
    ];

    const iosBusy = buildForkShortcutActions({
      platformOs: "ios",
      needsYou: manyNeeds,
      recents: [recent("r-1")],
    });
    expect(iosBusy.map((a) => a.title)).toEqual(["First", "Second", "Third", "New task"]);

    const iosOneNeed = buildForkShortcutActions({
      platformOs: "ios",
      needsYou: manyNeeds.slice(0, 1),
      recents: [recent("r-1", "Recent one"), recent("r-2", "Recent two")],
    });
    expect(iosOneNeed.map((a) => [a.title, a.id])).toEqual([
      ["First", "thread:/threads/env-1/a"],
      ["Recent one", "thread:/threads/env-1/r-1"],
      ["New task", "new-task"],
      ["New Window", NEW_WINDOW_SHORTCUT_ID],
    ]);
    // The SceneDelegate matches New Window by type; it must never route as an href.
    expect(iosOneNeed[3]?.params).toBeUndefined();

    const iosQuiet = buildForkShortcutActions({ platformOs: "ios", needsYou: [], recents: [] });
    expect(iosQuiet.map((a) => a.title)).toEqual(["New task", "New Window"]);

    const androidActions = buildForkShortcutActions({
      platformOs: "android",
      needsYou: manyNeeds,
      recents: [recent("r-1")],
    });
    expect(androidActions.map((a) => a.title)).toEqual(["First", "Second", "Third", "New task"]);
    const androidQuiet = buildForkShortcutActions({
      platformOs: "android",
      needsYou: [],
      recents: [],
    });
    expect(androidQuiet.map((a) => a.title)).toEqual(["New task"]);

    const singleSlot = buildForkShortcutActions({
      platformOs: "ios",
      maxDynamicItems: 1,
      needsYou: manyNeeds,
      recents: [recent("r-1")],
    });
    expect(singleSlot.map((a) => a.title)).toEqual(["New task"]);
  });

  it("produces only allowlisted hrefs and shortcutHref still rejects bad hrefs", () => {
    const actions = buildForkShortcutActions({
      platformOs: "ios",
      needsYou: [needs("thread/2", "approval", "2026-12-20T11:00:00.000Z", "Encoded", "env 1")],
      recents: [recent("r-1", "Recent", "env-2")],
    });

    for (const action of actions) {
      expect(shortcutHref(action)).toBe(action.params?.href ?? null);
    }

    const badActions = [
      { id: "missing", title: "Missing" },
      { id: "non-string", title: "Bad", params: { href: 123 } },
      { id: "settings", title: "Settings", params: { href: "/settings" } },
      { id: "external", title: "External", params: { href: "https://evil.example/threads/a/b" } },
      { id: "scheme", title: "Scheme", params: { href: "t3code://new-window" } },
      { id: "query", title: "Query", params: { href: "/threads/env-1/thread-1?x=1" } },
      { id: "hash", title: "Hash", params: { href: "/threads/env-1/thread-1#top" } },
      { id: "short", title: "Short", params: { href: "/threads/env-1" } },
      { id: "extra", title: "Extra", params: { href: "/threads/env-1/thread-1/files" } },
      { id: "double-slash", title: "Double", params: { href: "//new" } },
      { id: "js", title: "JS", params: { href: "javascript:alert(1)" } },
    ];

    for (const bad of badActions) {
      expect(shortcutHref(bad)).toBeNull();
    }
  });
});

describe("createDebouncedShortcutPublisher", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("coalesces rapid updates into one publish with the latest value", async () => {
    vi.useFakeTimers();
    const publish = vi.fn(async (_value: string) => {});
    const debounced = createDebouncedShortcutPublisher({ debounceMs: 500, publish });

    const p1 = debounced.schedule("first");
    vi.advanceTimersByTime(200);
    const p2 = debounced.schedule("second");
    vi.advanceTimersByTime(200);
    const p3 = debounced.schedule("third");

    expect(publish).not.toHaveBeenCalled();

    vi.advanceTimersByTime(499);
    expect(publish).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    await Promise.all([p1, p2, p3]);
    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenLastCalledWith("third");

    const p4 = debounced.schedule("fourth");
    await vi.advanceTimersByTimeAsync(500);
    await p4;
    expect(publish).toHaveBeenCalledTimes(2);
    expect(publish).toHaveBeenLastCalledWith("fourth");
  });

  it("cancels pending publishes on dispose", async () => {
    vi.useFakeTimers();
    const publish = vi.fn(async (_value: string) => {});
    const debounced = createDebouncedShortcutPublisher({ debounceMs: 500, publish });

    const pending = debounced.schedule("canceled");
    vi.advanceTimersByTime(250);
    debounced.dispose();
    await vi.advanceTimersByTimeAsync(1_000);
    await pending;
    expect(publish).not.toHaveBeenCalled();
  });

  it("propagates publish errors without breaking subsequent publishes", async () => {
    vi.useFakeTimers();
    const publish = vi
      .fn<(value: string) => Promise<void>>()
      .mockRejectedValueOnce(new Error("transient"))
      .mockResolvedValueOnce(undefined);
    const debounced = createDebouncedShortcutPublisher({ debounceMs: 100, publish });

    const failed = debounced.schedule("first").catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(100);
    expect(await failed).toBeInstanceOf(Error);

    const recovered = debounced.schedule("second");
    await vi.advanceTimersByTimeAsync(100);
    await recovered;
    expect(publish).toHaveBeenCalledTimes(2);
    expect(publish).toHaveBeenLastCalledWith("second");
  });
});
