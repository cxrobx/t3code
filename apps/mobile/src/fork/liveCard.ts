import { addPushToStartTokenListener } from "expo-widgets";
import { Platform } from "react-native";

import { forkPushBridgeUrl } from "./pushBridge";

/**
 * CX fork: the push bridge owns the Live Activity. It starts the card by push when a thread needs
 * an answer, failed or finished unopened, and ends it when nothing does, so the app never starts
 * one of its own because work is running.
 */
export function forkOwnsLiveCard(): boolean {
  return forkPushBridgeUrl() !== null;
}

let pushToStartToken: string | null = null;

/** Added to the device registration so the bridge can start the card while the app is closed. */
export function forkPushToStartToken(): { readonly pushToStartToken?: string } {
  return pushToStartToken === null ? {} : { pushToStartToken };
}

export function observeForkPushToStartToken(onToken: () => void): () => void {
  if (Platform.OS !== "ios" || !forkOwnsLiveCard()) return () => {};
  const subscription = addPushToStartTokenListener((event) => {
    if (!event.activityPushToStartToken || event.activityPushToStartToken === pushToStartToken) {
      return;
    }
    pushToStartToken = event.activityPushToStartToken;
    onToken();
  });
  return () => subscription.remove();
}
