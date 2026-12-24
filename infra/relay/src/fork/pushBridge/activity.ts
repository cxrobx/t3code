// CX fork: what the push bridge would publish per thread, computed from the T3 server's shell.
// Mirrors apps/server/src/relay/AgentAwarenessRelay.ts, which the official server runs against
// its own projection; the bridge reads the same rows over the shell subscription instead.
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationProjectShell } from "@t3tools/contracts/orchestrationProject";
import {
  isListedThreadLineage,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import type { RelayAgentActivityState } from "@t3tools/contracts/relay";
import {
  projectThreadAwarenessV2,
  subagentUserWait,
  type SubagentRequestAwareness,
} from "@t3tools/shared/agentAwareness";
import * as DateTime from "effect/DateTime";

import type { WaitRef } from "./request.ts";

const DETAIL_MAX_LENGTH = 160;
const REDACTED_FAILURE_DETAIL = "The agent run failed.";
// The server confirms a removal or completion this long before publishing it: a run can end
// moments before its continuation starts, and every move into completed alerts.
export const CONFIRM_DELAY_MS = 5_000;
// The widget marks a Live Activity stale 10 minutes after each push, so working rows are renewed sooner.
export const HEARTBEAT_INTERVAL_MS = 4 * 60 * 1_000;

export interface DesiredThread {
  readonly state: RelayAgentActivityState | null;
  /** The request the state waits on, the thread's own or a child's. */
  readonly waitRequestId: string | null;
  readonly wait: WaitRef | null;
  readonly latestRunId: string | null;
  /** Completed after the bridge started, so a first publish may announce it. */
  readonly terminalSinceStart: boolean;
  /** The completion this thread would announce were it not settled; see the hold below. */
  readonly unsettledCompletion: RelayAgentActivityState | null;
}

export interface ShellView {
  readonly environmentId: EnvironmentId;
  readonly threads: ReadonlyArray<OrchestrationV2ThreadShell>;
  readonly projects: ReadonlyArray<Pick<OrchestrationProjectShell, "id" | "title">>;
}

const epochMillis = (value: DateTime.Utc | null | undefined) =>
  value == null ? null : DateTime.toEpochMillis(value);

/** apps/server ProjectionStore.isSnoozed, which the server checks at completion time. */
export function isSnoozed(thread: OrchestrationV2ThreadShell, nowMs: number): boolean {
  const snoozedUntilMs = epochMillis(thread.snoozedUntil);
  if (snoozedUntilMs === null || snoozedUntilMs <= nowMs) return false;
  if ((thread.pendingGuestMessageCount ?? 0) > 0) return false;
  const snoozedAtMs = epochMillis(thread.snoozedAt);
  if (
    thread.pendingRuntimeRequest !== null &&
    (thread.pendingRuntimeRequest.kind !== "user_input" ||
      snoozedAtMs === null ||
      DateTime.toEpochMillis(thread.pendingRuntimeRequest.createdAt) > snoozedAtMs)
  ) {
    return false;
  }
  const completedAtMs = epochMillis(thread.latestRunCompletedAt);
  const wokeOnError =
    thread.status === "failed" &&
    (snoozedAtMs === null || (completedAtMs !== null && completedAtMs > snoozedAtMs));
  return !wokeOnError;
}

function snoozedCompletion(
  thread: OrchestrationV2ThreadShell,
  state: { readonly phase: string } | null,
): boolean {
  if (state?.phase !== "completed" || thread.latestRunCompletedAt == null) return false;
  const completedAt = DateTime.toEpochMillis(thread.latestRunCompletedAt);
  const snoozedAt = epochMillis(thread.snoozedAt);
  if (snoozedAt !== null && completedAt < snoozedAt) return false;
  return isSnoozed(thread, completedAt);
}

export function sanitizeState(
  state: RelayAgentActivityState | null,
): RelayAgentActivityState | null {
  if (state === null) return null;
  const { detail: _detail, ...rest } = state;
  const detail = (state.phase === "failed" ? REDACTED_FAILURE_DETAIL : state.detail)
    ?.trim()
    .slice(0, DETAIL_MAX_LENGTH)
    .trim();
  return detail ? { ...rest, detail } : rest;
}

function topLevelThreadId(
  child: OrchestrationV2ThreadShell,
  byId: ReadonlyMap<ThreadId, OrchestrationV2ThreadShell>,
): ThreadId | null {
  const seen = new Set<ThreadId>([child.id]);
  let current: OrchestrationV2ThreadShell | undefined = child;
  while (
    current?.lineage.relationshipToParent === "subagent" ||
    current?.lineage.sideChat === true
  ) {
    const parentId: ThreadId | null = current.lineage.parentThreadId;
    if (parentId === null || seen.has(parentId)) return null;
    seen.add(parentId);
    current = byId.get(parentId);
  }
  return current?.id ?? null;
}

interface ChildRequest extends SubagentRequestAwareness {
  readonly child: OrchestrationV2ThreadShell;
}

/** The newest user-only wait of a subagent or side chat below each top-level thread. */
function pendingSubagentRequests(
  threads: ReadonlyArray<OrchestrationV2ThreadShell>,
): ReadonlyMap<ThreadId, ChildRequest> {
  const byId = new Map(threads.map((thread) => [thread.id, thread]));
  const pending = new Map<ThreadId, ChildRequest>();
  for (const child of threads) {
    if (child.archivedAt !== null) continue;
    const wait = subagentUserWait(child);
    if (wait === null) continue;
    const parentId = topLevelThreadId(child, byId);
    if (parentId === null) continue;
    const current = pending.get(parentId);
    if (current === undefined || DateTime.isGreaterThan(child.updatedAt, current.updatedAt)) {
      pending.set(parentId, {
        requestId: wait.id,
        updatedAt: child.updatedAt,
        waitsForInput: wait.waitsForInput,
        child,
      });
    }
  }
  return pending;
}

const isEndedPhase = (phase: string | undefined) => phase === "completed" || phase === "failed";

/**
 * CX fork: each parent's newest side chat result, for the parent to announce. A stopped or quiet
 * run has nothing to announce, the same as a thread's own.
 */
function latestSideChatResults(
  threads: ReadonlyArray<OrchestrationV2ThreadShell>,
): ReadonlyMap<ThreadId, OrchestrationV2ThreadShell> {
  const latest = new Map<ThreadId, OrchestrationV2ThreadShell>();
  for (const thread of threads) {
    const parentId = thread.lineage.parentThreadId;
    if (thread.lineage.sideChat !== true || parentId === null) continue;
    if (thread.archivedAt !== null || thread.latestRunCompletedAt == null) continue;
    if (thread.status !== "completed" && thread.status !== "failed") continue;
    if (thread.latestRunStopRequested === true || thread.latestRunQuiet === true) continue;
    const current = latest.get(parentId);
    if (
      current?.latestRunCompletedAt == null ||
      DateTime.isGreaterThan(thread.latestRunCompletedAt, current.latestRunCompletedAt)
    ) {
      latest.set(parentId, thread);
    }
  }
  return latest;
}

/**
 * The parent's state for a side chat result newer than anything the parent itself has to show.
 * The parent's own wait, work or newer result comes first. Settling the parent does not hide it:
 * the result is new since then.
 */
function sideChatResultState(
  input: { environmentId: EnvironmentId; project: Pick<OrchestrationProjectShell, "id" | "title"> },
  parent: OrchestrationV2ThreadShell,
  own: RelayAgentActivityState | null,
  sideChat: OrchestrationV2ThreadShell | undefined,
): RelayAgentActivityState | null {
  if (sideChat?.latestRunCompletedAt == null) return null;
  if (own !== null && !isEndedPhase(own.phase)) return null;
  if (
    own !== null &&
    parent.latestRunCompletedAt != null &&
    !DateTime.isGreaterThan(sideChat.latestRunCompletedAt, parent.latestRunCompletedAt)
  ) {
    return null;
  }
  // The side chat's run under the parent's identity, so the row names and opens the parent.
  const state = projectThreadAwarenessV2({
    ...input,
    thread: {
      ...sideChat,
      id: parent.id,
      title: parent.title,
      lineage: parent.lineage,
      settledOverride: null,
    },
  });
  if (state === null || !isEndedPhase(state.phase)) return null;
  return {
    ...state,
    detail: state.phase === "failed" ? "A side chat failed." : "A side chat finished.",
  };
}

/** What each listed thread would publish now. Threads with no state are absent. */
export function desiredThreads(view: ShellView, startedAtMs: number): Map<ThreadId, DesiredThread> {
  const projectById = new Map(view.projects.map((project) => [project.id, project]));
  const subagentRequests = pendingSubagentRequests(view.threads);
  const sideChatResults = latestSideChatResults(view.threads);
  const desired = new Map<ThreadId, DesiredThread>();
  for (const thread of view.threads) {
    if (thread.archivedAt !== null || !isListedThreadLineage(thread.lineage)) continue;
    const project = projectById.get(thread.projectId);
    if (project === undefined) continue;
    const pendingSubagentRequest = subagentRequests.get(thread.id) ?? null;
    const input = { environmentId: view.environmentId, project, thread };
    const raw = projectThreadAwarenessV2({ ...input, pendingSubagentRequest });
    const childDrivesWait =
      pendingSubagentRequest !== null && raw?.phase !== projectThreadAwarenessV2(input)?.phase;
    const ownRequest = thread.pendingRuntimeRequest;
    // A wait can also be on work only the user can finish, which has no request to answer.
    const asking = childDrivesWait ? pendingSubagentRequest.child : thread;
    const asked = asking.pendingRuntimeRequest;
    const wait =
      asked !== null && asked.kind !== "auth_refresh"
        ? { threadId: asking.id, requestId: asked.id, userOnly: asked.userOnly === true }
        : null;
    const ownState = snoozedCompletion(thread, raw) ? null : sanitizeState(raw);
    const sideChat = sideChatResults.get(thread.id);
    const sideChatState = sanitizeState(sideChatResultState(input, thread, ownState, sideChat));
    const state = sideChatState ?? ownState;
    const unsettled =
      thread.settledOverride === "settled"
        ? sanitizeState(
            projectThreadAwarenessV2({ ...input, thread: { ...thread, settledOverride: null } }),
          )
        : null;
    const completedAtMs = epochMillis(thread.latestRunCompletedAt);
    desired.set(thread.id, {
      state,
      waitRequestId: childDrivesWait
        ? pendingSubagentRequest.requestId
        : ownRequest !== null && ownRequest.kind !== "auth_refresh"
          ? ownRequest.id
          : null,
      wait,
      latestRunId: sideChatState !== null ? (sideChat?.latestRunId ?? null) : thread.latestRunId,
      terminalSinceStart:
        sideChatState !== null
          ? (epochMillis(sideChat?.latestRunCompletedAt) ?? 0) > startedAtMs
          : completedAtMs !== null && completedAtMs > startedAtMs,
      unsettledCompletion: unsettled?.phase === "completed" ? unsettled : null,
    });
  }
  return desired;
}

/** The server's publish identity: a state minus its time, keyed by the run or wait behind it. */
export function publishIdentity(
  state: RelayAgentActivityState | null,
  waitRequestId: string | null,
  latestRunId: string | null,
): string {
  if (state === null) return "null";
  const { updatedAt: _updatedAt, ...meaningful } = state;
  const id = state.phase === "completed" || state.phase === "failed" ? latestRunId : waitRequestId;
  return JSON.stringify(id === null ? meaningful : [meaningful, id]);
}

const isWaiting = (phase: string | undefined) =>
  phase === "waiting_for_approval" || phase === "waiting_for_input";
const isWorking = (phase: string | undefined) => phase === "starting" || phase === "running";
const isTerminal = (phase: string | undefined) => phase === "completed" || phase === "failed";

export interface Publication {
  readonly threadId: ThreadId;
  readonly state: RelayAgentActivityState | null;
  readonly wait?: WaitRef | null;
}

export interface PublisherSnapshot {
  readonly published: Readonly<Record<string, string>>;
}

/**
 * Decides which thread states to publish, with the server's rules: unchanged states are skipped,
 * removals and completions wait out a confirmation window, an old completion is never announced
 * at startup, a wait keeps its first time, and working threads are renewed by a heartbeat.
 */
export class Publisher {
  private readonly published: Map<ThreadId, string>;
  private readonly confirmDeadlines = new Map<ThreadId, number>();
  private readonly heldCompletions = new Set<ThreadId>();
  private readonly waitTimes = new Map<ThreadId, { identity: string; updatedAt: string }>();
  private readonly heartbeatDue = new Map<ThreadId, boolean>();
  private readonly startedAtMs: number;

  constructor(
    startedAtMs: number,
    restored: PublisherSnapshot | null = null,
    /** Threads the restored rows show working, so a restart keeps renewing them. */
    workingThreadIds: ReadonlyArray<string> = [],
  ) {
    this.startedAtMs = startedAtMs;
    this.published = new Map(
      Object.entries(restored?.published ?? {}) as Array<[ThreadId, string]>,
    );
    for (const threadId of workingThreadIds) {
      if (this.published.has(threadId as ThreadId))
        this.heartbeatDue.set(threadId as ThreadId, false);
    }
  }

  snapshot(): PublisherSnapshot {
    return { published: Object.fromEntries(this.published) };
  }

  /** Marks every working thread for renewal on the next pass. */
  markHeartbeat(): void {
    for (const threadId of this.heartbeatDue.keys()) this.heartbeatDue.set(threadId, true);
  }

  /** Earliest pending confirmation, so the caller can run another pass then. */
  nextDeadline(): number | null {
    let next: number | null = null;
    for (const deadline of this.confirmDeadlines.values()) {
      if (next === null || deadline < next) next = deadline;
    }
    return next;
  }

  private mayHoldRow(threadId: ThreadId): boolean {
    const identity = this.published.get(threadId);
    return identity !== undefined && identity !== "null";
  }

  pass(view: ShellView, nowMs: number): ReadonlyArray<Publication> {
    const desired = desiredThreads(view, this.startedAtMs);
    const ids = new Set<ThreadId>([...desired.keys(), ...this.published.keys()]);
    const publications: Publication[] = [];
    for (const threadId of ids) {
      const publication = this.decide(threadId, desired.get(threadId) ?? null, nowMs);
      if (publication !== null) publications.push(publication);
    }
    return publications;
  }

  private decide(
    threadId: ThreadId,
    next: DesiredThread | null,
    nowMs: number,
  ): Publication | null {
    const state = next?.state ?? null;
    const identity = publishIdentity(state, next?.waitRequestId ?? null, next?.latestRunId ?? null);
    const mayHoldRow = this.mayHoldRow(threadId);
    if (state === null && !mayHoldRow) {
      // Nothing published, nothing to clear; forget the thread entirely.
      this.forget(threadId);
      return null;
    }
    if (isTerminal(state?.phase) && !mayHoldRow && next?.terminalSinceStart !== true) return null;
    const previous = this.published.get(threadId);
    const heartbeat =
      this.heartbeatDue.get(threadId) === true && isWorking(state?.phase) && previous === identity;
    if (
      previous === identity &&
      !heartbeat &&
      !(state === null && this.heldCompletions.has(threadId))
    ) {
      this.confirmDeadlines.delete(threadId);
      this.heldCompletions.delete(threadId);
      return null;
    }

    if (state === null || state.phase === "completed") {
      if (state?.phase === "completed") this.heldCompletions.add(threadId);
      const deadline = this.confirmDeadlines.get(threadId);
      if (deadline === undefined) {
        this.confirmDeadlines.set(threadId, nowMs + CONFIRM_DELAY_MS);
        return null;
      }
      if (nowMs < deadline) return null;
      // Settled during the hold, not resumed: announce the completion before clearing the card.
      if (state === null && this.heldCompletions.has(threadId) && next?.unsettledCompletion) {
        const completion = next.unsettledCompletion;
        this.heldCompletions.delete(threadId);
        this.waitTimes.delete(threadId);
        this.heartbeatDue.delete(threadId);
        this.confirmDeadlines.set(threadId, nowMs + CONFIRM_DELAY_MS);
        this.published.set(threadId, publishIdentity(completion, null, next.latestRunId));
        return { threadId, state: completion };
      }
    }
    this.confirmDeadlines.delete(threadId);
    this.heldCompletions.delete(threadId);

    let published = state;
    if (published !== null && isWaiting(published.phase)) {
      const waitKey = publishIdentity(
        { ...published, projectTitle: "" },
        next?.waitRequestId ?? null,
        null,
      );
      const kept = this.waitTimes.get(threadId);
      if (kept?.identity === waitKey) published = { ...published, updatedAt: kept.updatedAt };
      this.waitTimes.set(threadId, { identity: waitKey, updatedAt: published.updatedAt });
    } else {
      this.waitTimes.delete(threadId);
    }
    // A fresh time makes the card re-render, which renews its stale date.
    if (heartbeat && published !== null) {
      published = { ...published, updatedAt: DateTime.formatIso(DateTime.makeUnsafe(nowMs)) };
    }
    if (isWorking(published?.phase)) this.heartbeatDue.set(threadId, false);
    else this.heartbeatDue.delete(threadId);
    this.published.set(threadId, identity);
    return {
      threadId,
      state: published,
      wait: isWaiting(published?.phase) ? (next?.wait ?? null) : null,
    };
  }

  private forget(threadId: ThreadId): void {
    this.published.delete(threadId);
    this.confirmDeadlines.delete(threadId);
    this.heldCompletions.delete(threadId);
    this.waitTimes.delete(threadId);
    this.heartbeatDue.delete(threadId);
  }
}
