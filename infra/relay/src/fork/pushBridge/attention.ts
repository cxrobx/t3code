// CX fork: the Live Activity shows only what Chris has to look at — threads waiting on him and
// threads that finished or failed since he last opened them. Working threads never hold the card.
import type {
  RelayAgentActivityAggregateState,
  RelayAgentActivityState,
} from "@t3tools/contracts/relay";
import * as DateTime from "effect/DateTime";

import { statusForPhase } from "../../agentActivity/agentActivityAggregate.ts";
import {
  isExpiredAgentActivityState,
  isTerminalPhase,
  MAX_ACTIVITY_ROWS,
  sanitizeAgentActivityAggregateState,
} from "../../agentActivity/agentActivityPayloads.ts";
import type { ShellView } from "./activity.ts";

// iOS ends a Live Activity after 8 hours, so an unread result older than that leaves the card.
const UNREAD_FOR_MS = 8 * 60 * 60 * 1_000;

/** The widget's optional copy (AgentActivityText), filled in so the header fits this card. */
interface CardText {
  readonly outOfDate: string;
  readonly failed: string;
  readonly done: string;
  readonly workFailed: string;
  readonly workCompleted: string;
  readonly statusOutOfDate: string;
  readonly approval: string;
  readonly input: string;
  readonly noActiveAgents: string;
  readonly activeAgents: Readonly<Record<string, string>>;
  readonly active: Readonly<Record<string, string>>;
  readonly needAttention: Readonly<Record<string, string>>;
  readonly needYou: Readonly<Record<string, string>>;
}

export type CardAggregate = RelayAgentActivityAggregateState & { readonly text: CardText };

export const isWaitingPhase = (phase: string | undefined) =>
  phase === "waiting_for_approval" || phase === "waiting_for_input";

/**
 * Threads whose latest run ended after they were last opened. One never opened counts only when a
 * person wrote in it: scheduled and delegated runs report elsewhere.
 */
export function unreadThreadIds(view: ShellView, nowMs: number): ReadonlySet<string> {
  const unread = new Set<string>();
  for (const thread of view.threads) {
    const completedAt = thread.latestRunCompletedAt;
    if (completedAt == null || thread.latestRunQuiet === true) continue;
    const completedAtMs = DateTime.toEpochMillis(completedAt);
    if (nowMs - completedAtMs > UNREAD_FOR_MS) continue;
    if (thread.lastVisitedAt === undefined) continue;
    const visited = thread.lastVisitedAt;
    const isUnread =
      visited === null
        ? thread.latestUserAuthoredMessageAt != null && thread.delegatedFrom === undefined
        : completedAtMs > DateTime.toEpochMillis(visited);
    if (isUnread) unread.add(thread.id);
  }
  // A side chat's result is announced on its parent (activity.ts), so it is unread there until
  // the side chat, or the parent after it finished, is opened.
  const lastVisitedMs = new Map(
    view.threads.map((thread) => [thread.id, epochMillis(thread.lastVisitedAt)] as const),
  );
  for (const thread of view.threads) {
    const parentId = thread.lineage.parentThreadId;
    if (thread.lineage.sideChat !== true || parentId === null || thread.archivedAt !== null)
      continue;
    if (thread.status !== "completed" && thread.status !== "failed") continue;
    const completedAtMs = epochMillis(thread.latestRunCompletedAt);
    if (completedAtMs === null || nowMs - completedAtMs > UNREAD_FOR_MS) continue;
    const seenAtMs = Math.max(
      epochMillis(thread.lastVisitedAt) ?? Number.NEGATIVE_INFINITY,
      lastVisitedMs.get(parentId) ?? Number.NEGATIVE_INFINITY,
    );
    if (completedAtMs > seenAtMs) unread.add(parentId);
  }
  return unread;
}

const epochMillis = (value: DateTime.Utc | null | undefined) =>
  value == null ? null : DateTime.toEpochMillis(value);

const priority = (phase: string) => (isWaitingPhase(phase) ? 0 : phase === "failed" ? 1 : 2);

function cardText(waiting: number, finished: number, failed: number): CardText {
  const ended = finished + failed;
  return {
    outOfDate: "Out of date",
    failed: "Failed",
    done: ended > 1 ? `${ended} done` : "Done",
    workFailed: failed === 1 ? "1 thread failed" : `${failed} threads failed`,
    workCompleted: finished === 1 ? "1 thread finished" : `${finished} threads finished`,
    statusOutOfDate: "Out of date",
    approval: "Approval",
    input: "Input",
    noActiveAgents: "Nothing needs you",
    // The header reads "<activeAgents> · <needAttention>".
    activeAgents: { [String(waiting)]: ended > 0 ? `${ended} finished` : "CX Code" },
    active: {},
    needAttention: { [String(waiting)]: waiting === 1 ? "1 needs you" : `${waiting} need you` },
    needYou: {},
  };
}

/** What the card shows now, or null when nothing needs him and it should not be there. */
export function attentionAggregate(
  states: ReadonlyArray<RelayAgentActivityState>,
  unread: ReadonlySet<string>,
  nowMs: number,
  showFinished = true,
): CardAggregate | null {
  const rows = states
    .filter((state) =>
      isWaitingPhase(state.phase)
        ? !isExpiredAgentActivityState(state, nowMs)
        : isTerminalPhase(state) &&
          unread.has(state.threadId) &&
          (showFinished || state.phase === "failed"),
    )
    .toSorted(
      (a, b) => priority(a.phase) - priority(b.phase) || b.updatedAt.localeCompare(a.updatedAt),
    );
  if (rows.length === 0) return null;
  const waiting = rows.filter((row) => isWaitingPhase(row.phase)).length;
  const failed = rows.filter((row) => row.phase === "failed").length;
  return {
    ...sanitizeAgentActivityAggregateState({
      title: "CX Code",
      subtitle: waiting > 0 ? "Needs you" : "Finished",
      activeCount: waiting,
      updatedAt: rows.reduce(
        (latest, row) => (row.updatedAt > latest ? row.updatedAt : latest),
        "",
      ),
      activities: rows.slice(0, MAX_ACTIVITY_ROWS).map((row) => ({
        environmentId: row.environmentId,
        threadId: row.threadId,
        projectTitle: row.projectTitle,
        threadTitle: row.threadTitle,
        modelTitle: row.modelTitle,
        phase: row.phase,
        status: statusForPhase(row.phase),
        updatedAt: row.updatedAt,
        deepLink: row.deepLink,
      })),
    }),
    text: cardText(waiting, rows.length - waiting - failed, failed),
  };
}

/**
 * The card's last state when it ends. iOS can ignore an end push with no content-state, which
 * left a "Done" card up after the thread was opened, so every end carries this.
 */
export function clearedCard(updatedAt: string): CardAggregate {
  return {
    ...sanitizeAgentActivityAggregateState({
      title: "CX Code",
      subtitle: "Nothing needs you",
      activeCount: 0,
      updatedAt,
      activities: [],
    }),
    text: cardText(0, 0, 0),
  };
}

/** Identifies each row's reason for being shown, so a dismissed card returns only for a new one. */
export const attentionKeys = (aggregate: RelayAgentActivityAggregateState) =>
  aggregate.activities.map((row) => `${row.threadId}|${row.phase}|${row.updatedAt}`);
