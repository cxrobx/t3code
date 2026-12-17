import Constants from "expo-constants";
import type { ManagedRelay } from "@t3tools/client-runtime/relay";
import type * as Layer from "effect/Layer";
import type * as HttpClient from "effect/http/HttpClient";

import {
  parsePushBridgeConfig,
  withPushBridge,
  type ForkPushBridgeConfig,
} from "./pushBridgeClient";

/** CX fork: this build's push bridge (see pushBridgeClient.ts), or null when it has none. */
export function forkPushBridgeConfig(): ForkPushBridgeConfig | null {
  return parsePushBridgeConfig(Constants.expoConfig?.extra);
}

export function forkPushBridgeUrl(): string | null {
  return forkPushBridgeConfig()?.url ?? null;
}

/** Wraps the managed relay layer so its mobile calls reach the bridge, when this build has one. */
export function withForkPushBridge<ROut, E, RIn>(
  layer: Layer.Layer<ROut | ManagedRelay.ManagedRelayClient, E, RIn>,
): Layer.Layer<ROut | ManagedRelay.ManagedRelayClient, E, RIn | HttpClient.HttpClient> {
  const config = forkPushBridgeConfig();
  return config === null ? layer : withPushBridge(layer, config);
}
