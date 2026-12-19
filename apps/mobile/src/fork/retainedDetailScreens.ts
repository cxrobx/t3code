// CX fork: a page that left the router stays mounted until UIKit reports it dismissed. When that
// report never comes, the old thread sits under every later page (Back flashes it) until restart.
// A screen that finished appearing ends every transition in its column, so drop leftovers then.

interface RetainedScreens<Route extends { readonly key: string }> {
  readonly routes: readonly Route[];
  readonly completed: ReadonlySet<string>;
}

/** Drops pages the router no longer holds, once a screen has finished appearing. */
export function dropRetainedDetailScreens<
  Route extends { readonly key: string },
  State extends RetainedScreens<Route>,
>(current: State, liveKeys: ReadonlySet<string>): State {
  const stale = current.routes.filter((route) => !liveKeys.has(route.key));
  if (stale.length === 0) return current;
  return {
    ...current,
    routes: current.routes.filter((route) => liveKeys.has(route.key)),
    completed: new Set([...current.completed, ...stale.map((route) => route.key)]),
  };
}
