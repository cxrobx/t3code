import { useSyncExternalStore } from "react";

// CX fork: a thread with side chats always shows a "Side chats" pill above the composer.
// It starts collapsed; expanding it slides the chats out. The choice lasts per thread for this
// app session. Thread identities are `${environmentId}:${threadId}`.
let expandedThreads: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function setExpanded(threadIdentity: string, expanded: boolean) {
  const next = new Set(expandedThreads);
  if (expanded) next.add(threadIdentity);
  else next.delete(threadIdentity);
  expandedThreads = next;
  for (const listener of listeners) listener();
}

export function useForkSideChatsRow(threadIdentity: string | null) {
  const expandedSet = useSyncExternalStore(subscribe, () => expandedThreads);
  const expanded = threadIdentity !== null && expandedSet.has(threadIdentity);
  return {
    expanded,
    toggle: () => {
      if (threadIdentity !== null) setExpanded(threadIdentity, !expanded);
    },
  };
}
