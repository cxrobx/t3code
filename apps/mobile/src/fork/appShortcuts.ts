// CX fork: wires Home Screen quick actions to live "needs Chris" thread state on iOS and Android,
// debounced and deduplicated so busy agents do not churn the launcher menu.
import * as QuickActions from "expo-quick-actions";
import * as Atom from "effect/reactivity/Atom";
import { getMessages } from "gt-react-native";
import { Platform } from "react-native";

import type { RecentThreadShortcut } from "../persistence/imperative";
import { appAtomRegistry } from "../state/atom-registry";
import { environmentThreadShells } from "../state/threads";
import {
  buildForkShortcutActions,
  createDebouncedShortcutPublisher,
  forkSupportsAppShortcuts,
  sameNeedsYouShortcuts,
  selectNeedsYouThreadShortcuts,
  SHORTCUT_PUBLISH_DEBOUNCE_MS,
  shortcutActionsSignature,
  type NeedsYouThreadShortcut,
} from "./appShortcutsModel";
import { forkSideChatActivityAtom } from "./sideChatActivity";

export { forkSupportsAppShortcuts };

export const forkNeedsYouThreadShortcutsAtom = Atom.make(
  (get): ReadonlyArray<NeedsYouThreadShortcut> => {
    const threads = get(environmentThreadShells.liveNavigationThreadShellsAtom);
    const sideChatActivity = get(forkSideChatActivityAtom);
    return selectNeedsYouThreadShortcuts(threads, sideChatActivity, new Date().toISOString());
  },
).pipe(Atom.withEquality(sameNeedsYouShortcuts), Atom.withLabel("fork-needs-you-thread-shortcuts"));

export function createForkAppShortcutsPublisher() {
  let lastSignature: string | null = null;
  let generation = 0;

  const debounced = createDebouncedShortcutPublisher<ReadonlyArray<RecentThreadShortcut>>({
    debounceMs: SHORTCUT_PUBLISH_DEBOUNCE_MS,
    publish: async (recents) => {
      const currentGeneration = ++generation;
      const needsYou = appAtomRegistry.get(forkNeedsYouThreadShortcutsAtom) ?? [];
      const m = await getMessages();
      if (currentGeneration !== generation) return;
      const actions = buildForkShortcutActions({
        needsYou,
        recents,
        platformOs: Platform.OS,
        m,
      });
      const signature = shortcutActionsSignature(actions);
      if (signature === lastSignature) return;
      await QuickActions.setItems(actions);
      if (currentGeneration === generation) lastSignature = signature;
    },
  });

  return {
    publish: (recents: ReadonlyArray<RecentThreadShortcut>) => debounced.schedule(recents),
    subscribe(onNeedsYouChange: () => void): () => void {
      const unsubscribe = appAtomRegistry.subscribe(
        forkNeedsYouThreadShortcutsAtom,
        () => onNeedsYouChange(),
        { immediate: false },
      );
      return () => {
        generation += 1;
        unsubscribe();
        debounced.dispose();
      };
    },
  };
}
