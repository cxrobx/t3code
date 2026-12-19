import { describe, expect, it } from "vite-plus/test";

import { reconcileStackScreens } from "../native/workspace-stack-projection";
import { dropRetainedDetailScreens } from "./retainedDetailScreens";

const route = (key: string) => ({ key });

describe("dropRetainedDetailScreens", () => {
  it("drops a page whose dismissal never arrived, so later selections stop stacking on it", () => {
    // The old thread left the router but UIKit never reported it dismissed.
    const retained = reconcileStackScreens([route("old")], [route("ask")], new Set());
    expect(retained.map((r) => r.key)).toEqual(["old", "ask"]);

    const settled = dropRetainedDetailScreens(
      { routes: retained, completed: new Set<string>() },
      new Set(["ask"]),
    );
    expect(settled.routes.map((r) => r.key)).toEqual(["ask"]);
    // The next reconcile must not bring it back.
    expect(
      reconcileStackScreens(settled.routes, [route("ask")], settled.completed).map((r) => r.key),
    ).toEqual(["ask"]);
  });

  it("keeps the same state when every page is still in the router", () => {
    const state = { routes: [route("a"), route("b")], completed: new Set<string>() };
    expect(dropRetainedDetailScreens(state, new Set(["a", "b"]))).toBe(state);
  });

  it("drops everything once Back has revealed the list", () => {
    const state = { routes: [route("old"), route("ask")], completed: new Set(["x"]) };
    const settled = dropRetainedDetailScreens(state, new Set(["home"]));
    expect(settled.routes).toEqual([]);
    expect([...settled.completed].sort()).toEqual(["ask", "old", "x"]);
  });
});
