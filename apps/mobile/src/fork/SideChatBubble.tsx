import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ReactNode } from "react";
import { View } from "react-native";

import { SymbolView } from "../components/ui/AppSymbol";
import { forkSideChatActivity } from "./sideChatActivity";
import type { SideChatActivity } from "./sideChatActivityModel";

const BUBBLE_TINT: Readonly<Record<SideChatActivity, string>> = {
  input: "accent-adaptive-indigo-600-300",
  working: "accent-adaptive-sky-600-400",
  done: "accent-adaptive-emerald-600-400",
};

/** The row's status with a side chat bubble in front of it, when a side chat has something. */
export function forkSideChatStatus(
  thread: EnvironmentThreadShell,
  selectedTintClassName: string | null,
  status: ReactNode,
): ReactNode {
  const activity = forkSideChatActivity(thread);
  if (activity === null) return status;
  return (
    <View className="flex-row items-center gap-1.5">
      <SymbolView
        name="bubble.left"
        size={11}
        tintColorClassName={selectedTintClassName ?? BUBBLE_TINT[activity]}
        type="monochrome"
        weight="semibold"
      />
      {status}
    </View>
  );
}
