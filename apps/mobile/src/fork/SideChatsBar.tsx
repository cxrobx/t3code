import {
  hasUnseenCompletion,
  resolveThreadListRowStatus,
} from "@t3tools/client-runtime/state/thread-status";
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
import { NoScrollEdgeEffect } from "./noScrollEdgeEffect";
import { SIDE_CHAT_DONE_FOR_MS } from "./sideChatActivityModel";
import { useForkSideChatsRow } from "./sideChatsRow";

const CHIPS_ENTER = FadeInLeft.duration(180).reduceMotion(ReduceMotion.System);
const CHIPS_EXIT = FadeOutLeft.duration(140).reduceMotion(ReduceMotion.System);

type SideChatDot = "approval" | "input" | "request" | "failed" | "working" | "done";

// The colors the thread list gives these statuses, so a chip's dot matches the side chat's own row
// (and the notification that announced it).
const DOT_CLASS: Readonly<Record<SideChatDot, string>> = {
  approval: "bg-warning-foreground",
  input: "bg-adaptive-indigo-600-300",
  request: "bg-adaptive-fuchsia-600-300",
  failed: "bg-danger-foreground",
  working: "bg-adaptive-sky-600-400",
  done: "bg-adaptive-emerald-600-400",
};
// Which dot the collapsed pill shows when its chats differ: what needs the user first.
const DOT_RANK: Readonly<Record<SideChatDot, number>> = {
  approval: 6,
  input: 5,
  request: 4,
  failed: 3,
  done: 2,
  working: 1,
};

/**
 * A side chat's dot, from the same status its row in the thread list shows. A side chat that was
 * never opened counts its result as unseen (upstream does not), within the window the parent's
 * row uses, so an old one does not light up forever.
 */
function sideChatDot(sideChat: EnvironmentThreadShell): SideChatDot | null {
  switch (resolveThreadListRowStatus(sideChat)) {
    case "approval":
    case "limited":
      return "approval";
    case "input":
    case "action":
      return "input";
    case "request":
      return "request";
    case "failed":
      return "failed";
    case "preparing":
    case "working":
      return "working";
    case "ready": {
      if (sideChat.lastVisitedAt) return hasUnseenCompletion(sideChat) ? "done" : null;
      const completedAt = Date.parse(sideChat.latestRun?.completedAt ?? "");
      if (Number.isNaN(completedAt) || Date.now() - completedAt > SIDE_CHAT_DONE_FOR_MS)
        return null;
      return hasUnseenCompletion({ ...sideChat, lastVisitedAt: new Date(0).toISOString() })
        ? "done"
        : null;
    }
    default:
      return null;
  }
}

/**
 * CX fork: replaces the closable side chats row with a pill that stays while the thread has side
 * chats. Tapping it slides the chats out or tucks them away. A dot in the thread list's colors marks
 * each chat that wants a look (approval, input, an unread result, or a run), and the collapsed pill
 * shows the most urgent one.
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
  const dots = sideChats.map(sideChatDot);
  const pillDot = dots.reduce<SideChatDot | null>(
    (best, dot) => (dot !== null && (best === null || DOT_RANK[dot] > DOT_RANK[best]) ? dot : best),
    null,
  );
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
        {!expanded && pillDot !== null ? (
          <View className={cn("h-1.5 w-1.5 rounded-full", DOT_CLASS[pillDot])} />
        ) : null}
        <SymbolView
          name={expanded ? "chevron.left" : "chevron.right"}
          size={10}
          tintColorClassName="accent-foreground-muted"
        />
      </Pressable>
      {expanded ? (
        <Animated.View className="flex-1" entering={CHIPS_ENTER} exiting={CHIPS_EXIT}>
          <NoScrollEdgeEffect>
            <ScrollView horizontal showsHorizontalScrollIndicator={false}>
              <View className="flex-row gap-1 pr-4">
                {sideChats.map((sideChat, index) => {
                  const dot = dots[index] ?? null;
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
                          dot === "approval"
                            ? gt`Open side chat ${{ title: sideChat.title }}, needs approval`
                            : dot === "input"
                              ? gt`Open side chat ${{ title: sideChat.title }}, needs input`
                              : dot === "request"
                                ? gt`Open side chat ${{ title: sideChat.title }}, has a request`
                                : dot === "failed"
                                  ? gt`Open side chat ${{ title: sideChat.title }}, failed`
                                  : dot === "done"
                                    ? gt`Open side chat ${{ title: sideChat.title }}, done`
                                    : dot === "working"
                                      ? gt`Open side chat ${{ title: sideChat.title }}, working`
                                      : gt`Open side chat ${{ title: sideChat.title }}`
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
                        {dot === null ? null : (
                          <View
                            className={cn("h-1.5 w-1.5 shrink-0 rounded-full", DOT_CLASS[dot])}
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
          </NoScrollEdgeEffect>
        </Animated.View>
      ) : null}
    </View>
  );
}
