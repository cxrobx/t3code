import { useSyncExternalStore } from "react";

// CX fork: the side chats row stays above the composer whenever a thread has side chats.
// Closing it hides it for that thread, for this app session, until reopened from the thread menu.
let hiddenThreads: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function setHidden(threadIdentity: string, hidden: boolean) {
  const next = new Set(hiddenThreads);
  if (hidden) next.add(threadIdentity);
  else next.delete(threadIdentity);
  hiddenThreads = next;
  for (const listener of listeners) listener();
}

export function useForkSideChatsRow(threadIdentity: string | null) {
  const hidden = useSyncExternalStore(subscribe, () => hiddenThreads);
  const visible = threadIdentity === null || !hidden.has(threadIdentity);
  return {
    visible,
    hide: () => {
      if (threadIdentity !== null) setHidden(threadIdentity, true);
    },
    toggle: () => {
      if (threadIdentity !== null) setHidden(threadIdentity, visible);
    },
  };
}
