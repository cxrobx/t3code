// CX fork: Home Screen quick actions put threads that need Chris first (approval, question,
// failure, unread completion), then recent threads to fill, then "New task". Reuses the app's
// thread-list row status and side-chat activity helpers instead of a second definition.
import type { Action } from "expo-quick-actions";
import { type M, mSource, msg } from "gt-react-native";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  effectiveSnoozed,
  hasUnseenRunFailure,
  type ThreadSnoozeShell,
} from "@t3tools/client-runtime/state/thread-settled";
import {
  hasUnseenCompletion,
  resolveThreadListRowStatus,
  type ThreadListRowStatusInput,
} from "@t3tools/client-runtime/state/thread-status";

import type { RecentThreadShortcut } from "../persistence/imperative";
import type { SideChatActivityEntry } from "./sideChatActivityModel";

// iOS Home Screen quick actions display at most 4 items total, including static Info.plist items.
// The app declares none: "New Window" is dynamic so threads that need Chris sit above it.
export const MAX_HOME_SCREEN_SHORTCUTS = 4;
export const IOS_STATIC_SHORTCUT_COUNT = 0;
export const SHORTCUT_PUBLISH_DEBOUNCE_MS = 500;

const NEW_TASK_SHORTCUT_ID = "new-task";
const NEW_TASK_SHORTCUT_HREF = "/new";
// Matched by type in the fork's SceneDelegate (plugins/withForkMultipleWindows.cjs), not by href.
export const NEW_WINDOW_SHORTCUT_ID = "fork.new-window";
const ANDROID_SHORTCUT_ICON = "shortcut_icon";

export type NeedsYouReason = "approval" | "question" | "failed" | "finished";

export interface NeedsYouThreadShortcut extends RecentThreadShortcut {
  readonly reason: NeedsYouReason;
  /** ISO timestamp for recency ordering within the same urgency. */
  readonly at: string;
}

export type NeedsYouThreadInput = Omit<ThreadListRowStatusInput, "source"> &
  Omit<ThreadSnoozeShell, "source"> &
  Pick<
    EnvironmentThreadShell,
    "environmentId" | "id" | "title" | "updatedAt" | "settledOverride" | "archivedAt" | "deletedAt"
  > & {
    readonly source?:
      | Pick<EnvironmentThreadShell["source"], "pendingRuntimeRequest" | "latestRunQuiet">
      | undefined;
  };

const REASON_PRIORITY: Readonly<Record<NeedsYouReason, number>> = {
  approval: 0,
  question: 1,
  failed: 2,
  finished: 3,
};

const IOS_REASON_ICON: Readonly<Record<NeedsYouReason, Action["icon"]>> = {
  approval: "symbol:exclamationmark.shield.fill",
  question: "symbol:questionmark.circle.fill",
  failed: "symbol:exclamationmark.circle.fill",
  finished: "symbol:checkmark.circle.fill",
};

export function forkSupportsAppShortcuts(platformOs: string): boolean {
  return platformOs === "ios" || platformOs === "android";
}

export function maxDynamicShortcutCount(platformOs: string): number {
  const staticCount = platformOs === "ios" ? IOS_STATIC_SHORTCUT_COUNT : 0;
  return Math.max(0, MAX_HOME_SCREEN_SHORTCUTS - staticCount);
}

function compareIsoDesc(left: string, right: string): number {
  const leftMs = Date.parse(left);
  const rightMs = Date.parse(right);
  const leftValid = Number.isFinite(leftMs);
  const rightValid = Number.isFinite(rightMs);
  if (leftValid && rightValid && leftMs !== rightMs) return rightMs - leftMs;
  if (leftValid !== rightValid) return leftValid ? -1 : 1;
  return right.localeCompare(left);
}

function newerIso(left: string | null, right: string | null): string {
  if (left === null) return right ?? "";
  if (right === null) return left;
  return compareIsoDesc(left, right) <= 0 ? left : right;
}

/**
 * Whether a listed thread needs Chris right now, reusing the same status and unseen-result checks
 * as the thread list row and side-chat rollup.
 */
export function threadNeedsYou(
  thread: NeedsYouThreadInput,
  sideChatActivity: SideChatActivityEntry | undefined,
  nowIso: string,
): { readonly reason: NeedsYouReason; readonly at: string } | null {
  if (thread.archivedAt !== null || thread.deletedAt !== null) return null;
  const status = resolveThreadListRowStatus(thread);
  const snoozed = effectiveSnoozed(thread, { now: nowIso });
  const settled = thread.settledOverride === "settled";
  switch (status) {
    case "approval":
      return { reason: "approval", at: thread.updatedAt };
    case "input":
    case "action":
    case "request":
      if (snoozed) return null;
      return { reason: "question", at: thread.pendingUserInputAt ?? thread.updatedAt };
    case "failed":
      if (settled || snoozed) return null;
      return {
        reason: "failed",
        at: thread.latestRun?.completedAt ?? thread.latestRun?.startedAt ?? thread.updatedAt,
      };
    case "limited":
      if (settled || snoozed) return null;
      if (thread.latestRun?.status === "failed" && !hasUnseenRunFailure(thread)) return null;
      return {
        reason: "failed",
        at: thread.latestRun?.completedAt ?? thread.latestRun?.startedAt ?? thread.updatedAt,
      };
    case "ready": {
      const ownFinished = !settled && !snoozed && hasUnseenCompletion(thread);
      const sideChatFinished = sideChatActivity?.activity === "done";
      if (!ownFinished && !sideChatFinished) return null;
      const ownAt = ownFinished ? (thread.latestRun?.completedAt ?? thread.updatedAt) : null;
      const sideChatAt = sideChatFinished ? sideChatActivity.at : null;
      return { reason: "finished", at: newerIso(ownAt, sideChatAt) };
    }
    default:
      return null;
  }
}

export function compareNeedsYouShortcuts(
  left: NeedsYouThreadShortcut,
  right: NeedsYouThreadShortcut,
): number {
  const urgencyDiff = REASON_PRIORITY[left.reason] - REASON_PRIORITY[right.reason];
  if (urgencyDiff !== 0) return urgencyDiff;
  const timeDiff = compareIsoDesc(left.at, right.at);
  if (timeDiff !== 0) return timeDiff;
  const envDiff = left.environmentId.localeCompare(right.environmentId);
  if (envDiff !== 0) return envDiff;
  return left.threadId.localeCompare(right.threadId);
}

export function selectNeedsYouThreadShortcuts(
  threads: ReadonlyArray<NeedsYouThreadInput>,
  sideChatActivityByKey: ReadonlyMap<string, SideChatActivityEntry>,
  nowIso: string,
): ReadonlyArray<NeedsYouThreadShortcut> {
  const needsYou: NeedsYouThreadShortcut[] = [];
  for (const thread of threads) {
    const sideChat = sideChatActivityByKey.get(`${thread.environmentId}:${thread.id}`);
    const match = threadNeedsYou(thread, sideChat, nowIso);
    if (match === null) continue;
    needsYou.push({
      environmentId: thread.environmentId,
      threadId: thread.id,
      title: thread.title,
      reason: match.reason,
      at: match.at,
    });
  }
  return needsYou.sort(compareNeedsYouShortcuts);
}

/** Equality on ordered shortcut content so streaming timestamp ticks do not trigger republishes. */
export function sameNeedsYouShortcuts(
  left: ReadonlyArray<NeedsYouThreadShortcut>,
  right: ReadonlyArray<NeedsYouThreadShortcut>,
): boolean {
  if (left.length !== right.length) return false;
  return left.every((item, index) => {
    const other = right[index];
    return (
      other !== undefined &&
      item.environmentId === other.environmentId &&
      item.threadId === other.threadId &&
      item.title === other.title &&
      item.reason === other.reason
    );
  });
}

function threadShortcutHref(thread: RecentThreadShortcut): string {
  return `/threads/${encodeURIComponent(thread.environmentId)}/${encodeURIComponent(thread.threadId)}`;
}

function threadShortcutKey(
  thread: Pick<RecentThreadShortcut, "environmentId" | "threadId">,
): string {
  return `${thread.environmentId}\0${thread.threadId}`;
}

function threadShortcutLabel(thread: RecentThreadShortcut, m: M): string {
  const title = thread.title.trim();
  return title.length > 0
    ? title
    : m(msg({ context: "fallback name for an untitled thread" })`Thread`);
}

function needsYouSubtitle(reason: NeedsYouReason, m: M): string {
  switch (reason) {
    case "approval":
      return m(msg("Needs approval"));
    case "question":
      return m(msg("Question"));
    case "failed":
      return m(msg("Failed"));
    case "finished":
      return m(msg("Finished"));
  }
}

export function buildForkShortcutActions(input: {
  readonly needsYou: ReadonlyArray<NeedsYouThreadShortcut>;
  readonly recents: ReadonlyArray<RecentThreadShortcut>;
  readonly platformOs: string;
  readonly maxDynamicItems?: number;
  readonly m?: M;
}): Action[] {
  const m = input.m ?? mSource;
  const maxDynamic = input.maxDynamicItems ?? maxDynamicShortcutCount(input.platformOs);
  if (maxDynamic <= 0) return [];

  const isIos = input.platformOs === "ios";
  // Threads that need Chris may take every slot but New task's; New Window (iOS only) goes first
  // when they do. Recent threads only fill what is left after reserving New Window.
  const threadSlots = Math.max(0, maxDynamic - 1);
  const recentSlots = Math.max(0, maxDynamic - (isIos ? 2 : 1));
  const actions: Action[] = [];
  const seen = new Set<string>();

  for (const thread of [...input.needsYou].sort(compareNeedsYouShortcuts)) {
    if (actions.length >= threadSlots) break;
    const key = threadShortcutKey(thread);
    if (seen.has(key)) continue;
    seen.add(key);
    const href = threadShortcutHref(thread);
    actions.push({
      id: `thread:${href}`,
      title: threadShortcutLabel(thread, m),
      subtitle: needsYouSubtitle(thread.reason, m),
      icon: isIos ? IOS_REASON_ICON[thread.reason] : ANDROID_SHORTCUT_ICON,
      params: { href },
    });
  }

  for (const thread of input.recents) {
    if (actions.length >= recentSlots) break;
    const key = threadShortcutKey(thread);
    if (seen.has(key)) continue;
    seen.add(key);
    const href = threadShortcutHref(thread);
    actions.push({
      id: `thread:${href}`,
      title: threadShortcutLabel(thread, m),
      icon: isIos ? "symbol:bubble.left" : ANDROID_SHORTCUT_ICON,
      params: { href },
    });
  }

  actions.push({
    id: NEW_TASK_SHORTCUT_ID,
    title: m(msg("New task")),
    icon: isIos ? "symbol:square.and.pencil" : ANDROID_SHORTCUT_ICON,
    params: { href: NEW_TASK_SHORTCUT_HREF },
  });

  if (isIos && actions.length < maxDynamic) {
    actions.push({
      id: NEW_WINDOW_SHORTCUT_ID,
      title: m(msg("New Window")),
      icon: "symbol:plus.rectangle.on.rectangle",
    });
  }

  return actions;
}

export function shortcutActionsSignature(actions: ReadonlyArray<Action>): string {
  return JSON.stringify(
    actions.map((action) => [
      action.id,
      action.title,
      action.subtitle ?? null,
      action.icon ?? null,
      action.params?.href ?? null,
    ]),
  );
}

export function createDebouncedShortcutPublisher<T>(options: {
  readonly debounceMs: number;
  readonly publish: (value: T) => Promise<void>;
}) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;
  let latest: { readonly value: T } | null = null;
  let pending: Array<{
    readonly resolve: () => void;
    readonly reject: (reason: unknown) => void;
  }> = [];

  const flush = () => {
    timer = null;
    const entry = latest;
    const waiters = pending;
    latest = null;
    pending = [];
    if (disposed || entry === null) {
      for (const waiter of waiters) waiter.resolve();
      return;
    }
    void options.publish(entry.value).then(
      () => {
        for (const waiter of waiters) waiter.resolve();
      },
      (error: unknown) => {
        for (const waiter of waiters) waiter.reject(error);
      },
    );
  };

  return {
    schedule(value: T): Promise<void> {
      if (disposed) return Promise.resolve();
      latest = { value };
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(flush, options.debounceMs);
      return new Promise<void>((resolve, reject) => {
        pending.push({ resolve, reject });
      });
    },
    dispose(): void {
      disposed = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      latest = null;
      const waiters = pending;
      pending = [];
      for (const waiter of waiters) waiter.resolve();
    },
  };
}
