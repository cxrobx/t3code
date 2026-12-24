// CX fork: what a parent thread's side chats are doing, so its row in the thread list can show
// it. Upstream rolls up only a side chat's question or approval; this adds that one is working
// and that one finished since it (or its parent) was last opened. Pure, so it is tested alone.
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";

export type SideChatActivity = "input" | "working" | "done";

export interface SideChatActivityEntry {
  readonly activity: SideChatActivity;
  /** When the side chat that decides the activity last changed, ISO. */
  readonly at: string;
}

// An unread side chat result older than this no longer lifts its parent, so the first launch of
// this build does not pull every old side chat's parent back out of Settled.
export const SIDE_CHAT_DONE_FOR_MS = 3 * 24 * 60 * 60 * 1_000;

const ACTIVE_STATUSES: ReadonlySet<string> = new Set([
  "preparing",
  "queued",
  "starting",
  "running",
  "waiting",
]);
const RANK: Readonly<Record<SideChatActivity, number>> = { done: 1, working: 2, input: 3 };

type SideChatShell = Pick<
  OrchestrationV2ThreadShell,
  | "id"
  | "lineage"
  | "archivedAt"
  | "deletedAt"
  | "status"
  | "pendingRuntimeRequest"
  | "latestRunCompletedAt"
  | "latestRunQuiet"
  | "latestRunStopRequested"
  | "lastVisitedAt"
  | "updatedAt"
>;

const epochMillis = (value: DateTime.Utc | null | undefined) =>
  value == null ? null : DateTime.toEpochMillis(value);

/** One side chat's activity, or null when it has nothing to show its parent. */
export function sideChatActivityOf(
  sideChat: SideChatShell,
  parent: Pick<OrchestrationV2ThreadShell, "lastVisitedAt"> | undefined,
  nowMs: number,
): SideChatActivity | null {
  if (sideChat.archivedAt !== null || sideChat.deletedAt !== null) return null;
  const request = sideChat.pendingRuntimeRequest;
  if (request !== null && request.kind !== "auth_refresh") return "input";
  if (ACTIVE_STATUSES.has(sideChat.status)) return "working";
  if (
    sideChat.status !== "completed" ||
    sideChat.latestRunQuiet === true ||
    sideChat.latestRunStopRequested === true
  ) {
    return null;
  }
  const completedAt = epochMillis(sideChat.latestRunCompletedAt);
  if (completedAt === null || nowMs - completedAt > SIDE_CHAT_DONE_FOR_MS) return null;
  // Opening the side chat, or its parent after it finished, counts as having seen the result.
  const seenAt = Math.max(
    epochMillis(sideChat.lastVisitedAt) ?? Number.NEGATIVE_INFINITY,
    epochMillis(parent?.lastVisitedAt) ?? Number.NEGATIVE_INFINITY,
  );
  return completedAt > seenAt ? "done" : null;
}

/**
 * The strongest activity among each parent's side chats: a question beats work, work beats an
 * unread result. Parents with nothing to show are absent.
 */
export function sideChatActivityByParent(
  threads: ReadonlyArray<SideChatShell>,
  nowMs: number,
): ReadonlyMap<ThreadId, SideChatActivityEntry> {
  let byId: ReadonlyMap<ThreadId, SideChatShell> | undefined;
  const result = new Map<ThreadId, SideChatActivityEntry>();
  for (const thread of threads) {
    const parentId = thread.lineage.parentThreadId;
    if (thread.lineage.sideChat !== true || parentId === null) continue;
    byId ??= new Map(threads.map((candidate) => [candidate.id, candidate] as const));
    const activity = sideChatActivityOf(thread, byId.get(parentId), nowMs);
    if (activity === null) continue;
    const at =
      activity === "done" && thread.latestRunCompletedAt != null
        ? thread.latestRunCompletedAt
        : thread.updatedAt;
    const current = result.get(parentId);
    if (
      current === undefined ||
      RANK[activity] > RANK[current.activity] ||
      (RANK[activity] === RANK[current.activity] && DateTime.formatIso(at) > current.at)
    ) {
      result.set(parentId, { activity, at: DateTime.formatIso(at) });
    }
  }
  return result;
}

/** What a side chat's activity changes on its parent's row: it leaves Settled and Snoozed. */
export function sideChatTriageLift(
  parent: { readonly settledOverride?: string | null; readonly snoozedUntil?: string | null },
  entry: SideChatActivityEntry,
  nowMs: number,
) {
  const snoozed = parent.snoozedUntil != null && Date.parse(parent.snoozedUntil) > nowMs;
  return {
    ...(parent.settledOverride === "settled"
      ? { settledOverride: null, settledAt: null, unsettledAt: entry.at }
      : {}),
    ...(snoozed ? { snoozedUntil: null, snoozedAt: null } : {}),
  };
}
