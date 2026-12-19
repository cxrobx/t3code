import { useAtomValue } from "@effect/atom-react";
import { enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import {
  type EnvironmentThreadShell,
  threadRuntimeIsActive,
} from "@t3tools/client-runtime/state/models";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { Atom } from "effect/reactivity";
import { useMemo } from "react";

import { environmentCatalog } from "../connection/catalog";
import { scopedThreadKey } from "../lib/scopedEntities";
import { appAtomRegistry } from "../state/atom-registry";
import { environmentThreadShells, threadEnvironment } from "../state/threads";
import {
  type SideChatActivity,
  type SideChatActivityEntry,
  sideChatActivityByParent,
} from "./sideChatActivityModel";

// CX fork: a parent's row in the thread list follows its side chats. Its own run comes first;
// otherwise a working side chat shows Working and an unread result shows Done. While either
// lasts, a Settled parent is listed in the inbox, and a bubble beside the status says the state
// comes from a side chat. Opening the parent or the side chat (or settling the row) clears Done.

const EMPTY: ReadonlyMap<string, SideChatActivityEntry> = new Map();
let previous = EMPTY;

export const forkSideChatActivityAtom = Atom.make((get) => {
  const next = new Map<string, SideChatActivityEntry>();
  const nowMs = Date.now();
  for (const environmentId of enabledEnvironmentIds(get(environmentCatalog.catalogValueAtom))) {
    const threads = get(environmentThreadShells.environmentThreadsAtom(environmentId));
    for (const [threadId, entry] of sideChatActivityByParent(threads, nowMs)) {
      next.set(scopedThreadKey(environmentId, threadId), entry);
    }
  }
  if (next.size === 0) {
    previous = EMPTY;
    return previous;
  }
  if (
    next.size === previous.size &&
    [...next].every(([key, entry]) => {
      const prior = previous.get(key);
      return prior?.activity === entry.activity && prior.at === entry.at;
    })
  ) {
    return previous;
  }
  previous = next;
  return next;
}).pipe(Atom.withLabel("fork-side-chat-activity"));

const activityOfRow = new WeakMap<EnvironmentThreadShell, SideChatActivity>();
const rowsByThread = new WeakMap<EnvironmentThreadShell, Map<string, EnvironmentThreadShell>>();

function withSideChat(
  thread: EnvironmentThreadShell,
  entry: SideChatActivityEntry,
): EnvironmentThreadShell {
  const cacheKey = `${entry.activity}:${entry.at}`;
  let byEntry = rowsByThread.get(thread);
  const cached = byEntry?.get(cacheKey);
  if (cached !== undefined) return cached;
  const ownState =
    threadRuntimeIsActive(thread.runtime) ||
    thread.runtime?.status === "idle" ||
    thread.runtime?.status === "failed";
  const lifted = thread.settledOverride === "settled";
  const row: EnvironmentThreadShell = {
    ...thread,
    ...(lifted ? { settledOverride: null, settledAt: null, unsettledAt: entry.at } : {}),
    ...(entry.activity === "working" && !ownState ? { remoteWorking: true } : {}),
  };
  activityOfRow.set(row, entry.activity);
  if (byEntry === undefined) {
    byEntry = new Map();
    rowsByThread.set(thread, byEntry);
  }
  byEntry.set(cacheKey, row);
  return row;
}

/** The thread list's rows with their side chats' activity applied. */
export function useForkSideChatThreads(
  threads: ReadonlyArray<EnvironmentThreadShell>,
): ReadonlyArray<EnvironmentThreadShell> {
  const activity = useAtomValue(forkSideChatActivityAtom);
  return useMemo(() => {
    if (activity.size === 0) return threads;
    const next = threads.map((thread) => {
      const entry = activity.get(scopedThreadKey(thread.environmentId, thread.id));
      return entry === undefined ? thread : withSideChat(thread, entry);
    });
    return next.some((row, index) => row !== threads[index]) ? next : threads;
  }, [threads, activity]);
}

export function forkSideChatActivity(thread: EnvironmentThreadShell): SideChatActivity | null {
  return activityOfRow.get(thread) ?? null;
}

/** An unread side chat result reads as Done on a parent that is otherwise ready. */
export function forkSideChatDone(thread: EnvironmentThreadShell): boolean {
  return activityOfRow.get(thread) === "done";
}

/** Settling a parent that only a side chat result keeps in the inbox marks that result seen. */
export function forkDismissSideChatDone(thread: EnvironmentThreadShell): void {
  const entry = appAtomRegistry
    .get(forkSideChatActivityAtom)
    .get(scopedThreadKey(thread.environmentId, thread.id));
  if (entry?.activity !== "done") return;
  void runAtomCommand(
    appAtomRegistry,
    threadEnvironment.visit,
    {
      environmentId: thread.environmentId,
      input: { threadId: thread.id, visitedAt: new Date().toISOString() },
    },
    { label: "Mark side chat seen", reportFailure: false },
  );
}
