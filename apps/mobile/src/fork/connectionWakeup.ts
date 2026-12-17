import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

const listeners = new Set<() => void>();

/**
 * CX fork: an answer given from a notification wakes the app in the background, where upstream's
 * foreground signal never fires and the sockets from before the suspension are dead.
 */
export function wakeForkConnections(): void {
  for (const listener of listeners) listener();
}

export const forkConnectionWakeups = Stream.callback<"application-active-long">((queue) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const listener = () => void Queue.offerUnsafe(queue, "application-active-long");
      listeners.add(listener);
      return listener;
    }),
    (listener) => Effect.sync(() => void listeners.delete(listener)),
  ).pipe(Effect.asVoid),
);
