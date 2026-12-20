import { Platform } from "react-native";
import { requireOptionalNativeModule } from "expo";

import type { MobileThemeRuntimeState } from "../lib/mobileThemeRuntime";

// CX fork: the share sheet (plugins/fork/CXShareBox.swift) draws itself light or dark as the app does.
const native = requireOptionalNativeModule<{ setShareAppearance(mode: string): void }>(
  "CXForkNative",
);
let written: string | null = null;

export function forkSyncShareAppearance(
  state: Pick<MobileThemeRuntimeState, "themeMode" | "themeAppearance">,
) {
  if (Platform.OS !== "ios" || !native) return;
  const mode = state.themeMode === "system" ? "system" : state.themeAppearance;
  if (mode === written) return;
  written = mode;
  native.setShareAppearance(mode);
}
