import { setAgentAwarenessRelayTokenProvider } from "../features/agent-awareness/remoteRegistration";
import { forkPushBridgeConfig } from "./pushBridge";

const BRIDGE_IDENTITY = "cxcode-push-bridge";

/**
 * CX fork: with no T3 Connect account to sign in to, the push bridge's token stands in for one, so
 * device registration, Live Activity tokens and the snapshot all run as they would signed in.
 * Kept apart from pushBridge.ts, which the runtime imports, to avoid an import cycle.
 */
export function activateForkPushBridge(): boolean {
  const config = forkPushBridgeConfig();
  if (config === null) return false;
  setAgentAwarenessRelayTokenProvider(async () => config.token, BRIDGE_IDENTITY);
  return true;
}
