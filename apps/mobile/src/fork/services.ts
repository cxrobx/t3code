import { getAgentLiveActivities } from "../features/agent-awareness/agentLiveActivity";
import {
  refreshActiveLiveActivityRemoteRegistration,
  refreshAgentAwarenessRegistration,
} from "../features/agent-awareness/remoteRegistration";
import { runtime } from "../lib/runtime";
import { forkOwnsLiveCard, observeForkPushToStartToken } from "./liveCard";
import { installForkNotificationActions } from "./notificationActions";
import { activateForkPushBridge } from "./pushBridgeActivation";

const CARD_CHECK_MS = 15_000;

/**
 * iOS says nothing to JavaScript when a push starts the card, so look for one. A timer left over
 * from before a suspension fires as soon as iOS wakes the app for the new card.
 */
function watchForStartedCard(): () => void {
  if (!forkOwnsLiveCard()) return () => {};
  const seen = new Set<string>();
  const check = () => {
    const unseen = getAgentLiveActivities()
      .map((activity) => activity.getId())
      .filter((id) => !seen.has(id));
    if (unseen.length === 0) return;
    for (const id of unseen) seen.add(id);
    void runtime.runPromiseExit(refreshActiveLiveActivityRemoteRegistration());
  };
  const timer = setInterval(() => {
    try {
      check();
    } catch (error) {
      console.warn("[cx-fork] could not look for a started card", error);
    }
  }, CARD_CHECK_MS);
  return () => clearInterval(timer);
}

/**
 * CX fork: what has to run without a window, since a notification answer or a started card can
 * launch the app in the background. Installed with the app's other services in App.tsx.
 */
export function installForkServices(): () => void {
  const disposers = [
    installForkNotificationActions(),
    observeForkPushToStartToken(() => {
      void runtime.runPromiseExit(refreshAgentAwarenessRegistration());
    }),
    watchForStartedCard(),
  ];
  activateForkPushBridge();
  return () => {
    for (const dispose of disposers) dispose();
  };
}
