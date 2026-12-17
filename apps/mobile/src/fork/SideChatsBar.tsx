import { resolveThreadRequest } from "@t3tools/client-runtime/state/thread-status";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { T, useGT } from "gt-react-native";
import { Pressable, ScrollView, View } from "react-native";
import Animated, { FadeInLeft, FadeOutLeft, ReduceMotion } from "react-native-reanimated";

import { AppText as Text } from "../components/ui/AppText";
import { SymbolView } from "../components/ui/AppSymbol";
import { Menu } from "../components/ui/Menu";
import { cn } from "../lib/cn";
import { useThreadListActions } from "../features/home/useThreadListActions";
import { useOpenLinkedThread } from "../features/threads/useOpenLinkedThread";
import { useForkSideChatsRow } from "./sideChatsRow";

const CHIPS_ENTER = FadeInLeft.duration(180).reduceMotion(ReduceMotion.System);
const CHIPS_EXIT = FadeOutLeft.duration(140).reduceMotion(ReduceMotion.System);

function requestDotClass(needs: ReturnType<typeof resolveThreadRequest>) {
  return needs === "approval" ? "bg-warning-foreground" : "bg-adaptive-indigo-600-300";
}

/**
 * CX fork: replaces the closable side chats row with a pill that stays while the thread has side
 * chats. Tapping it slides the chats out or tucks them away; a dot marks chats waiting on the user.
 */
export function ForkSideChatsBar(props: {
  readonly sideChats: ReadonlyArray<EnvironmentThreadShell>;
  readonly threadKey: string;
}) {
  const { sideChats } = props;
  const { expanded, toggle } = useForkSideChatsRow(props.threadKey);
  const openLinkedThread = useOpenLinkedThread();
  const { confirmDeleteThread } = useThreadListActions();
  const gt = useGT();
  if (sideChats.length === 0) return null;
  const waiting = sideChats.map(resolveThreadRequest).find((needs) => needs !== null) ?? null;
  return (
    <View className="flex-row items-center gap-1 bg-thread-canvas py-2 pl-3">
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        className="shrink-0 flex-row items-center gap-1.5 rounded-full bg-subtle px-2.5 py-1 active:opacity-70"
        onPress={toggle}
      >
        <SymbolView
          name="bubble.left.and.bubble.right"
          size={12}
          tintColorClassName="accent-foreground-muted"
        />
        <Text className="text-xs text-foreground-muted">
          <T>Side chats</T>
        </Text>
        <Text className="text-xs text-foreground">{sideChats.length}</Text>
        {!expanded && waiting !== null ? (
          <View className={cn("h-1.5 w-1.5 rounded-full", requestDotClass(waiting))} />
        ) : null}
        <SymbolView
          name={expanded ? "chevron.left" : "chevron.right"}
          size={10}
          tintColorClassName="accent-foreground-muted"
        />
      </Pressable>
      {expanded ? (
        <Animated.View className="flex-1" entering={CHIPS_ENTER} exiting={CHIPS_EXIT}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false}>
            <View className="flex-row gap-1 pr-4">
              {sideChats.map((sideChat) => {
                const needs = resolveThreadRequest(sideChat);
                return (
                  <Menu
                    key={sideChat.id}
                    shouldOpenOnLongPress
                    title={sideChat.title}
                    actions={[
                      {
                        id: "delete",
                        title: gt`Delete side chat`,
                        image: "trash",
                        attributes: { destructive: true },
                      },
                    ]}
                    onPressAction={({ nativeEvent }) => {
                      if (nativeEvent.event === "delete") confirmDeleteThread(sideChat);
                    }}
                  >
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={
                        needs === null
                          ? gt`Open side chat ${{ title: sideChat.title }}`
                          : needs === "approval"
                            ? gt`Open side chat ${{ title: sideChat.title }}, needs approval`
                            : gt`Open side chat ${{ title: sideChat.title }}, needs input`
                      }
                      className="max-w-48 flex-row items-center gap-1.5 rounded-full bg-subtle px-2.5 py-1"
                      accessibilityActions={[{ name: "delete", label: gt`Delete side chat` }]}
                      onAccessibilityAction={(event) => {
                        if (event.nativeEvent.actionName === "delete")
                          confirmDeleteThread(sideChat);
                      }}
                      onPress={() =>
                        openLinkedThread({
                          environmentId: sideChat.environmentId,
                          threadId: sideChat.id,
                        })
                      }
                    >
                      {needs === null ? null : (
                        <View
                          className={cn(
                            "h-1.5 w-1.5 shrink-0 rounded-full",
                            requestDotClass(needs),
                          )}
                        />
                      )}
                      <Text className="shrink text-xs text-foreground" numberOfLines={1}>
                        {sideChat.title}
                      </Text>
                    </Pressable>
                  </Menu>
                );
              })}
            </View>
          </ScrollView>
        </Animated.View>
      ) : null}
    </View>
  );
}
