import { requireNativeView, requireOptionalNativeModule } from "expo";
import type { ReactNode } from "react";
import { Platform, type ViewProps } from "react-native";

function resolveNativeView() {
  try {
    const module = requireOptionalNativeModule<{
      readonly ViewPrototypes?: { readonly CXForkNative_NoScrollEdgeEffect?: unknown };
    }>("CXForkNative");
    if (!module?.ViewPrototypes?.CXForkNative_NoScrollEdgeEffect) return null;
    return requireNativeView<ViewProps>("CXForkNative", "NoScrollEdgeEffect");
  } catch {
    return null;
  }
}

const NativeNoScrollEdgeEffect = Platform.OS === "ios" ? resolveNativeView() : null;

/**
 * CX fork: keeps UIKit's scroll-edge blur off the scroll view inside. A bar near the composer (the
 * Duo's vertical bar) can attach its edge effect to a one-line strip, which then blurs entirely.
 * Builds without the native view render the children as they are.
 */
export function NoScrollEdgeEffect(props: { readonly children: ReactNode }) {
  if (!NativeNoScrollEdgeEffect) return props.children;
  return <NativeNoScrollEdgeEffect>{props.children}</NativeNoScrollEdgeEffect>;
}
