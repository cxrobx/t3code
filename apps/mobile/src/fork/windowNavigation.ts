import type { NavigationContainerRef } from "@react-navigation/native";

type RootNavigation = NavigationContainerRef<ReactNavigation.RootParamList>;

// CX fork: every window (iOS scene) mounts its own navigation container on the one JS runtime.
// App services navigate the newest window still open, so closing it hands the ref back.
const openWindows: RootNavigation[] = [];

export function attachWindowNavigation(
  ref: { current: RootNavigation | null },
  navigation: RootNavigation | null,
): () => void {
  ref.current = navigation;
  if (navigation === null) return () => {};
  openWindows.push(navigation);
  return () => {
    const index = openWindows.indexOf(navigation);
    if (index !== -1) openWindows.splice(index, 1);
    if (ref.current === navigation) ref.current = openWindows.at(-1) ?? null;
  };
}
