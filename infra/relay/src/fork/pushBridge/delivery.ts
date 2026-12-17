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
  alertForActivityRows,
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

import { attentionKeys } from "./attention.ts";

const MIN_LIVE_ACTIVITY_UPDATE_INTERVAL_MS = 15_000;
// A started card whose token never came back is given up on, so a later one can still start.
const PENDING_CARD_MS = 30 * 60 * 1_000;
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

/** A card this bridge asked iOS to start, until the app hands over its update token. */
export interface PendingCard {
  readonly startedAt: string;
}

export interface DeviceRecord {
  readonly deviceId: string;
  readonly label: string;
  readonly platform: "ios" | "android";
  readonly appVersion: string | null;
  readonly pushToken: string | null;
  readonly pushToStartToken?: string | null;
  readonly pendingCard?: PendingCard | null;
  /** The rows a card already showed here: one he swiped away returns only for something new. */
  readonly shownKeys?: ReadonlyArray<string>;
  readonly preferences: RelayAgentAwarenessPreferences;
  readonly updatedAt: string;
  readonly liveActivity: LiveActivityRecord | null;
}

export type LiveActivityDelivery = {
  readonly kind: "live_activity_start" | "live_activity_update" | "live_activity_end";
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

/** The card's next delivery. Its alerts are ordinary pushes, which can carry answer buttons. */
export function chooseLiveActivityDelivery(input: {
  readonly device: DeviceRecord;
  readonly aggregate: RelayAgentActivityAggregateState | null;
  readonly nowMs: number;
}): LiveActivityDelivery | null {
  const { device, aggregate } = input;
  const token = device.liveActivity?.activityPushToken ?? null;
  if (device.preferences.liveActivitiesEnabled === false || aggregate === null) {
    return token ? { kind: "live_activity_end", token, aggregate: null, alert: null } : null;
  }
  if (token) {
    const update = shouldUpdateLiveActivity({
      previousAggregate: device.liveActivity?.lastAggregate ?? null,
      nextAggregate: aggregate,
      lastDeliveryAt: device.liveActivity?.lastDeliveryAt ?? null,
      nowMs: input.nowMs,
    });
    return update ? { kind: "live_activity_update", token, aggregate, alert: null } : null;
  }
  if (!device.pushToStartToken) return null;
  const pendingSince = parseTime(device.pendingCard?.startedAt ?? null);
  if (pendingSince !== null && input.nowMs - pendingSince < PENDING_CARD_MS) return null;
  const shown = new Set(device.shownKeys ?? []);
  if (attentionKeys(aggregate).every((key) => shown.has(key))) return null;
  return {
    kind: "live_activity_start",
    token: device.pushToStartToken,
    aggregate,
    // iOS requires an alert on a start.
    alert: alertForActivityRows(aggregate.activities.slice(0, 1)),
  };
}

/** The alert push for one published state, when the device wants one. */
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

/** What one change sends to one device: its card's next state, and an alert per thread that warrants one. */
export function chooseDeliveries(input: {
  readonly device: DeviceRecord;
  readonly aggregate: RelayAgentActivityAggregateState | null;
  readonly states: ReadonlyArray<RelayAgentActivityState | null>;
  readonly nowMs: number;
}): ReadonlyArray<LiveActivityDelivery | PushDelivery> {
  if (input.device.platform !== "ios") return [];
  const card = chooseLiveActivityDelivery(input);
  const alerts = input.states.flatMap((state) => {
    const push = notificationForState({ device: input.device, state, nowMs: input.nowMs });
    return push === null ? [] : [push];
  });
  return card === null ? alerts : [card, ...alerts];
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
