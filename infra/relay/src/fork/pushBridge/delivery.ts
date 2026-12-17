// CX fork: per-device delivery choice, ported from infra/relay/src/agentActivity/ApnsDeliveries.ts
// (chooseDelivery and its helpers are private there). Everything it builds or compares comes from
// the relay's own payload, aggregate and alert modules, so the widget receives the same content.
import type {
  RelayAgentActivityAggregateState,
  RelayAgentActivityState,
  RelayAgentAwarenessPreferences,
} from "@t3tools/contracts/relay";

import { statusForPhase } from "../../agentActivity/agentActivityAggregate.ts";
import {
  alertForAttentionTransition,
  alertForNewlyTerminal,
  rowPhasesChanged,
  shouldAlertForActivity,
} from "../../agentActivity/agentActivityAlerts.ts";
import {
  isExpiredAgentActivityState,
  notificationForActivity,
} from "../../agentActivity/agentActivityPayloads.ts";
import type {
  ApnsLiveActivityAlert,
  ApnsNotificationPayload,
} from "../../agentActivity/apnsDeliveryJobs.ts";

const MIN_LIVE_ACTIVITY_UPDATE_INTERVAL_MS = 15_000;
const FRESHLY_ARMED_GRACE_MS = 2 * 60 * 1_000;
const PERMANENT_APNS_TOKEN_REASONS = new Set([
  "BadDeviceToken",
  "DeviceTokenNotForTopic",
  "Unregistered",
]);

export interface LiveActivityRecord {
  readonly activityPushToken: string | null;
  /** When the current token was armed; a fresh card is kept until its first state arrives. */
  readonly armedAt: string | null;
  readonly endedAt: string | null;
  readonly lastAggregate: RelayAgentActivityAggregateState | null;
  readonly lastDeliveryAt: string | null;
}

export interface DeviceRecord {
  readonly deviceId: string;
  readonly label: string;
  readonly platform: "ios" | "android";
  readonly appVersion: string | null;
  readonly pushToken: string | null;
  readonly preferences: RelayAgentAwarenessPreferences;
  readonly updatedAt: string;
  readonly liveActivity: LiveActivityRecord | null;
}

export type LiveActivityDelivery = {
  readonly kind: "live_activity_update" | "live_activity_end";
  readonly token: string;
  readonly aggregate: RelayAgentActivityAggregateState | null;
  readonly alert: ApnsLiveActivityAlert | null;
};

export type PushDelivery = {
  readonly kind: "push_notification";
  readonly token: string;
  readonly notification: ApnsNotificationPayload;
};

const parseTime = (value: string | null) => {
  if (value === null) return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? Number.NaN : ms;
};

function aggregateNeedsAttention(aggregate: RelayAgentActivityAggregateState): boolean {
  return aggregate.activities.some(
    (row) => row.phase === "waiting_for_approval" || row.phase === "waiting_for_input",
  );
}

function shouldUpdateLiveActivity(input: {
  readonly previousAggregate: RelayAgentActivityAggregateState | null;
  readonly nextAggregate: RelayAgentActivityAggregateState;
  readonly lastDeliveryAt: string | null;
  readonly nowMs: number;
}): boolean {
  if (!input.previousAggregate) return true;
  if (JSON.stringify(input.previousAggregate) === JSON.stringify(input.nextAggregate)) return false;
  if (input.previousAggregate.activeCount !== input.nextAggregate.activeCount) return true;
  if (aggregateNeedsAttention(input.nextAggregate)) return true;
  if (rowPhasesChanged(input.previousAggregate, input.nextAggregate)) return true;
  const lastDeliveryAtMs = parseTime(input.lastDeliveryAt);
  return (
    lastDeliveryAtMs === null ||
    Number.isNaN(lastDeliveryAtMs) ||
    input.nowMs - lastDeliveryAtMs >= MIN_LIVE_ACTIVITY_UPDATE_INTERVAL_MS
  );
}

/** The alert a Live Activity update carries, recomputed against what the card last showed. */
export function liveActivityAlert(input: {
  readonly device: DeviceRecord;
  readonly aggregate: RelayAgentActivityAggregateState | null;
  readonly nowMs: number;
}): ApnsLiveActivityAlert | null {
  const preferences = input.device.preferences;
  if (!preferences.notificationsEnabled || input.aggregate === null) return null;
  const previousAggregate = input.device.liveActivity?.lastAggregate ?? null;
  return (
    alertForAttentionTransition({
      previousAggregate,
      nextAggregate: input.aggregate,
      preferences,
    }) ??
    alertForNewlyTerminal({
      previousAggregate,
      nextAggregate: input.aggregate,
      preferences,
      nowMs: input.nowMs,
      includeUnobserved: true,
    })
  );
}

/** Suppressed updates must not fall back to alert pushes, or unchanged replays would ring. */
export function chooseLiveActivityDelivery(input: {
  readonly device: DeviceRecord;
  readonly aggregate: RelayAgentActivityAggregateState | null;
  readonly nowMs: number;
  readonly replay?: boolean;
}): LiveActivityDelivery | "suppressed" | null {
  const token = input.device.liveActivity?.activityPushToken ?? null;
  if (input.device.preferences.liveActivitiesEnabled === false) {
    return token ? { kind: "live_activity_end", token, aggregate: null, alert: null } : null;
  }
  if (!token) return null;
  if (input.aggregate === null) {
    const armedAtMs = parseTime(input.device.liveActivity?.armedAt ?? null);
    if (
      armedAtMs !== null &&
      !Number.isNaN(armedAtMs) &&
      input.nowMs - armedAtMs < FRESHLY_ARMED_GRACE_MS
    ) {
      return null;
    }
    return { kind: "live_activity_end", token, aggregate: null, alert: null };
  }
  const update = shouldUpdateLiveActivity({
    previousAggregate: input.device.liveActivity?.lastAggregate ?? null,
    nextAggregate: input.aggregate,
    lastDeliveryAt: input.device.liveActivity?.lastDeliveryAt ?? null,
    nowMs: input.nowMs,
  });
  if (!update) return "suppressed";
  return {
    kind: "live_activity_update",
    token,
    aggregate: input.aggregate,
    alert: input.replay ? null : liveActivityAlert(input),
  };
}

/** A fallback alert push for one published state, for a device without a Live Activity. */
export function notificationForState(input: {
  readonly device: DeviceRecord;
  readonly state: RelayAgentActivityState | null;
  readonly nowMs: number;
}): PushDelivery | null {
  const { device, state } = input;
  if (!device.pushToken || !state || isExpiredAgentActivityState(state, input.nowMs)) return null;
  if (!shouldAlertForActivity({ ...state, preferences: device.preferences, nowMs: input.nowMs })) {
    return null;
  }
  return {
    kind: "push_notification",
    token: device.pushToken,
    notification: notificationForActivity({ ...state, status: statusForPhase(state.phase) }),
  };
}

/**
 * What one publication sends to one device: a Live Activity update or end when the device has a
 * card, otherwise an alert push for each published state that warrants one.
 */
export function chooseDeliveries(input: {
  readonly device: DeviceRecord;
  readonly aggregate: RelayAgentActivityAggregateState | null;
  readonly states: ReadonlyArray<RelayAgentActivityState | null>;
  readonly nowMs: number;
  readonly replay?: boolean;
}): ReadonlyArray<LiveActivityDelivery | PushDelivery> {
  if (input.device.platform !== "ios") return [];
  const liveActivity = chooseLiveActivityDelivery(input);
  if (liveActivity === "suppressed") return [];
  if (liveActivity !== null) return [liveActivity];
  if (input.replay) return [];
  return input.states.flatMap((state) => {
    const push = notificationForState({ device: input.device, state, nowMs: input.nowMs });
    return push === null ? [] : [push];
  });
}

export function isPermanentTokenFailure(result: {
  readonly ok: boolean;
  readonly status: number;
  readonly reason?: string;
}): boolean {
  return (
    !result.ok &&
    (result.status === 410 ||
      (result.status === 400 &&
        result.reason !== undefined &&
        PERMANENT_APNS_TOKEN_REASONS.has(result.reason)))
  );
}
