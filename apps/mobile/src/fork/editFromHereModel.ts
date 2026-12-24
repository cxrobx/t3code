import { findRevertCheckpoint } from "@t3tools/client-runtime/state/thread-checkpoints";
import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import type { RunAttemptId, RunId } from "@t3tools/contracts/baseSchemas";
import {
  findProviderHandoffAtRewindBoundary,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2RunStatus,
  type OrchestrationV2UserMessageInputIntent,
} from "@t3tools/contracts/orchestrationV2";
import type { ServerProvider } from "@t3tools/contracts/server";
import { ATTACHMENT_ONLY_BOOTSTRAP_PROMPT } from "@t3tools/shared/composerContextReferences";

// CX fork: which user messages can be edited from, the way web's "Edit from here" decides it.
// Web derives this in apps/web (ChatView.logic.ts deriveAvailableRevertTurnCounts and
// session-logic.ts deriveRevertTurnCountByUserMessageId); mobile has no copy, so this ports it.
// Rewinding to "before a message" keeps every run up to the one before that message's run.

export type ForkRewindProjection = Pick<
  ThreadStructure,
  | "thread"
  | "runs"
  | "checkpoints"
  | "checkpointScopes"
  | "providerThreads"
  | "providerTurns"
  | "attempts"
  | "contextHandoffs"
>;

export interface ForkRewindState {
  /** The turn count to rewind to, by the run a user message started. */
  readonly targets: ReadonlyMap<RunId, number>;
  /** A run is open: web refuses to rewind until it is stopped. */
  readonly working: boolean;
}

export const EMPTY_FORK_REWIND_STATE: ForkRewindState = { targets: new Map(), working: false };

const SETTLED_RUN_STATUSES: ReadonlySet<OrchestrationV2RunStatus> = new Set([
  "completed",
  "interrupted",
  "failed",
  "cancelled",
  "rolled_back",
]);

/** Port of web's deriveAvailableRevertTurnCounts: the runs whose end the provider can return to. */
export function forkAvailableRevertTurnCounts(
  projection: ForkRewindProjection,
): Map<RunId | null, number> {
  const available = new Map<RunId | null, number>();
  const providerThread = projection.providerThreads.find(
    (candidate) => candidate.id === projection.thread.activeProviderThreadId,
  );
  if (
    !providerThread?.providerSessionId ||
    providerThread.providerInstanceId !== projection.thread.modelSelection.instanceId
  )
    return available;
  available.set(null, 0);
  const captured = new Set(
    projection.checkpoints.flatMap((checkpoint) =>
      checkpoint.runId !== null &&
      checkpoint.appRunOrdinal !== null &&
      checkpoint.status !== "stale"
        ? [checkpoint.runId]
        : [],
    ),
  );
  const attemptsById = new Map(projection.attempts.map((attempt) => [attempt.id, attempt]));
  const providerTurnsById = new Map<
    OrchestrationV2ProviderTurn["id"],
    OrchestrationV2ProviderTurn
  >();
  const latestTurnByAttempt = new Map<RunAttemptId, OrchestrationV2ProviderTurn>();
  for (const turn of projection.providerTurns) {
    providerTurnsById.set(turn.id, turn);
    if (turn.runAttemptId === null) continue;
    const latest = latestTurnByAttempt.get(turn.runAttemptId);
    if (latest === undefined || turn.ordinal > latest.ordinal) {
      latestTurnByAttempt.set(turn.runAttemptId, turn);
    }
  }
  for (const run of projection.runs) {
    if (
      providerThread.firstRunOrdinal === run.ordinal + 1 &&
      findProviderHandoffAtRewindBoundary(providerThread, run, projection.contextHandoffs)?.delivery
        ?.status === "inline" &&
      findRevertCheckpoint(projection, run.ordinal)?.conversationOnly
    ) {
      available.set(run.id, run.ordinal);
    }
    if (run.activeAttemptId === null || !captured.has(run.id)) continue;
    const attempt = attemptsById.get(run.activeAttemptId);
    const providerTurn =
      latestTurnByAttempt.get(run.activeAttemptId) ??
      (attempt?.providerTurnId == null ? undefined : providerTurnsById.get(attempt.providerTurnId));
    // A ready file checkpoint alone cannot restore the provider conversation.
    if (providerTurn?.providerThreadId === providerThread.id) available.set(run.id, run.ordinal);
  }
  return available;
}

/** Web's supportsConversationRollback: the provider running this thread can rewind it. */
export function forkSupportsConversationRollback(
  projection: Pick<ForkRewindProjection, "thread" | "providerThreads">,
  providers: ReadonlyArray<Pick<ServerProvider, "instanceId" | "supportsConversationRollback">>,
): boolean {
  const instanceId =
    projection.providerThreads.find(
      (candidate) => candidate.id === projection.thread.activeProviderThreadId,
    )?.providerInstanceId ?? projection.thread.modelSelection.instanceId;
  const provider = providers.find((candidate) => candidate.instanceId === instanceId);
  return provider !== undefined && provider.supportsConversationRollback !== false;
}

/**
 * The turn count each settled run's own message rewinds to. A message in run N rewinds to N - 1,
 * offered only when the provider can return to the end of run N - 1 (or to the thread start).
 */
export function deriveForkRewindState(
  projection: ForkRewindProjection | null,
  supportsConversationRollback: boolean,
): ForkRewindState {
  if (projection === null) return EMPTY_FORK_REWIND_STATE;
  const liveRuns = projection.runs.filter((run) => run.status !== "rolled_back");
  const working = liveRuns.some((run) => !SETTLED_RUN_STATUSES.has(run.status));
  if (!supportsConversationRollback) return { targets: new Map(), working };
  const available = forkAvailableRevertTurnCounts(projection);
  const threadStart =
    available.has(null) && findRevertCheckpoint(projection, 0) !== undefined ? 0 : undefined;
  const targets = new Map<RunId, number>();
  // Like web, a message rewinds to the end of the previous live run, not to ordinal - 1: after an
  // earlier rewind, the run numbered one below is rolled back and the server refuses it.
  let previous: (typeof liveRuns)[number] | null = null;
  for (const run of [...liveRuns].sort((a, b) => a.ordinal - b.ordinal)) {
    const target = previous === null ? threadStart : available.get(previous.id);
    previous = run;
    if (!SETTLED_RUN_STATUSES.has(run.status)) continue;
    if (target !== undefined) targets.set(run.id, target);
  }
  return { targets, working };
}

export function sameForkRewindState(a: ForkRewindState, b: ForkRewindState): boolean {
  if (a.working !== b.working || a.targets.size !== b.targets.size) return false;
  for (const [runId, target] of a.targets) {
    if (b.targets.get(runId) !== target) return false;
  }
  return true;
}

export interface ForkRewindMessage {
  readonly role: string;
  readonly runId: RunId | null;
  readonly inputIntent?: OrchestrationV2UserMessageInputIntent | undefined;
  readonly visibility?: string | undefined;
}

/** The turn count a feed message rewinds to, or null when it offers no "Edit from here". */
export function forkRewindTargetForMessage(
  state: ForkRewindState,
  message: ForkRewindMessage,
): number | null {
  if (
    message.role !== "user" ||
    message.runId === null ||
    // Inherited history belongs to the source thread, not this thread's checkpoints.
    message.visibility === "inherited" ||
    (message.inputIntent !== "turn_start" && message.inputIntent !== "queued_turn")
  )
    return null;
  return state.targets.get(message.runId) ?? null;
}

// apps/web/src/proposedPlan.ts PLAN_IMPLEMENTATION_PROMPT_PREFIX; web recalls such a message empty.
const PLAN_IMPLEMENTATION_PROMPT_PREFIX = "PLEASE IMPLEMENT THIS PLAN:\n";

/** The sent text as the composer gets it back; web drops the same generated prompts. */
export function forkRecalledPromptText(text: string): string {
  const trimmed = text.trim();
  if (
    trimmed === ATTACHMENT_ONLY_BOOTSTRAP_PROMPT ||
    trimmed.startsWith(PLAN_IMPLEMENTATION_PROMPT_PREFIX)
  )
    return "";
  return text;
}
