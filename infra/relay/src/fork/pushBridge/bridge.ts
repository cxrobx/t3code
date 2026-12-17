// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- CX fork host daemon: state saved to one local JSON file.
// CX fork: the relay's mobile side for one user — device and Live Activity registrations, the
// activity rows, and fan-out to APNs — kept in memory and saved to one local file.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type {
  RelayAgentActivitySnapshotResponse,
  RelayAgentActivityState,
  RelayDeviceRegistrationRequest,
  RelayLiveActivityRegistrationRequest,
} from "@t3tools/contracts/relay";
import * as Schema from "effect/Schema";

import { makeAggregateState } from "../../agentActivity/agentActivityAggregate.ts";
import {
  isExpiredAgentActivityState,
  isTerminalPhase,
} from "../../agentActivity/agentActivityPayloads.ts";
import type { PublisherSnapshot } from "./activity.ts";
import type { ApnsSender, DeliveryResult } from "./apns.ts";
import {
  chooseDeliveries,
  isPermanentTokenFailure,
  type DeviceRecord,
  type LiveActivityDelivery,
  type PushDelivery,
} from "./delivery.ts";

// The relay's TERMINAL_AGENT_ACTIVITY_DISPLAY_TTL_MS: an idle card is ended once its finished rows age out.
const IDLE_CARD_AFTER_MS = 15 * 60 * 1_000;

interface PersistedState {
  readonly version: 1;
  readonly devices: Record<string, DeviceRecord>;
  readonly rows: Record<string, RelayAgentActivityState>;
  readonly publisher: PublisherSnapshot | null;
}

export class DeviceNotRegistered extends Schema.TaggedError<DeviceNotRegistered>()(
  "DeviceNotRegistered",
  { deviceId: Schema.String },
) {}

export interface BridgeLog {
  readonly info: (message: string, fields?: Record<string, unknown>) => void;
  readonly warn: (message: string, fields?: Record<string, unknown>) => void;
}

export interface BridgeOptions {
  readonly stateFile: string | null;
  readonly apns: ApnsSender;
  readonly log: BridgeLog;
  readonly now: () => number;
}

const tokenSuffix = (token: string) => token.slice(-6);

export class Bridge {
  private devices: Map<string, DeviceRecord>;
  private rows: Map<string, RelayAgentActivityState>;
  private publisherSnapshot: PublisherSnapshot | null;
  private queue: Promise<void> = Promise.resolve();
  private readonly options: BridgeOptions;

  constructor(options: BridgeOptions) {
    this.options = options;
    const restored = options.stateFile ? readState(options.stateFile) : null;
    this.devices = new Map(Object.entries(restored?.devices ?? {}));
    this.rows = new Map(Object.entries(restored?.rows ?? {}));
    this.publisherSnapshot = restored?.publisher ?? null;
  }

  restoredPublisher(): PublisherSnapshot | null {
    return this.publisherSnapshot;
  }

  workingThreadIds(): ReadonlyArray<string> {
    return [...this.rows]
      .filter(([, state]) => state.phase === "running" || state.phase === "starting")
      .map(([threadId]) => threadId);
  }

  /** Runs one change at a time, so a registration never interleaves with a fan-out. */
  private serial<T>(task: () => Promise<T>): Promise<T> {
    const result = this.queue.then(task);
    this.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private save(): void {
    if (!this.options.stateFile) return;
    const state: PersistedState = {
      version: 1,
      devices: Object.fromEntries(this.devices),
      rows: Object.fromEntries(this.rows),
      publisher: this.publisherSnapshot,
    };
    const file = this.options.stateFile;
    NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true, mode: 0o700 });
    const temp = `${file}.${process.pid}.tmp`;
    NodeFS.writeFileSync(temp, JSON.stringify(state), { mode: 0o600 });
    NodeFS.renameSync(temp, file);
  }

  private aggregate(terminalState: RelayAgentActivityState | null = null) {
    return makeAggregateState({
      activeStates: [...this.rows.values()],
      terminalState,
      nowMs: this.options.now(),
    });
  }

  snapshot(): RelayAgentActivitySnapshotResponse {
    return { aggregate: this.aggregate() };
  }

  deviceCount(): number {
    return this.devices.size;
  }

  registerDevice(payload: RelayDeviceRegistrationRequest): Promise<void> {
    return this.serial(async () => {
      const now = new Date(this.options.now()).toISOString();
      const pushToken = payload.platform === "ios" ? (payload.pushToken ?? null) : null;
      // A token belongs to one device; a reinstall that kept it must not double-deliver.
      if (pushToken !== null) {
        for (const [id, device] of this.devices) {
          if (id !== payload.deviceId && device.pushToken === pushToken) {
            this.devices.set(id, { ...device, pushToken: null, updatedAt: now });
          }
        }
      }
      const existing = this.devices.get(payload.deviceId);
      this.devices.set(payload.deviceId, {
        deviceId: payload.deviceId,
        label: payload.label,
        platform: payload.platform,
        appVersion: payload.appVersion ?? null,
        pushToken,
        preferences: payload.preferences,
        updatedAt: now,
        liveActivity: existing?.liveActivity ?? null,
      });
      this.save();
      this.options.log.info("device registered", {
        deviceId: payload.deviceId,
        hasPushToken: pushToken !== null,
        liveActivitiesEnabled: payload.preferences.liveActivitiesEnabled,
        notificationsEnabled: payload.preferences.notificationsEnabled,
      });
      await this.replay(payload.deviceId);
    });
  }

  unregisterDevice(deviceId: string): Promise<void> {
    return this.serial(async () => {
      if (this.devices.delete(deviceId)) {
        this.save();
        this.options.log.info("device unregistered", { deviceId });
      }
    });
  }

  registerLiveActivity(payload: RelayLiveActivityRegistrationRequest): Promise<void> {
    return this.serial(async () => {
      const device = this.devices.get(payload.deviceId);
      if (device === undefined) throw new DeviceNotRegistered({ deviceId: payload.deviceId });
      const now = new Date(this.options.now()).toISOString();
      // One card per device. A token another device held moves here.
      for (const [id, other] of this.devices) {
        if (
          id !== payload.deviceId &&
          other.liveActivity?.activityPushToken === payload.activityPushToken
        ) {
          this.devices.set(id, {
            ...other,
            liveActivity: { ...other.liveActivity, activityPushToken: null, endedAt: now },
          });
        }
      }
      const current = device.liveActivity;
      // A foreground refresh of the same token keeps its arming time, or the grace could swallow an end.
      const armedAt =
        (current?.activityPushToken === payload.activityPushToken ? current.armedAt : null) ?? now;
      this.devices.set(payload.deviceId, {
        ...device,
        liveActivity: {
          activityPushToken: payload.activityPushToken,
          armedAt,
          endedAt: null,
          lastAggregate: null,
          lastDeliveryAt: null,
        },
      });
      this.save();
      this.options.log.info("live activity registered", {
        deviceId: payload.deviceId,
        token: tokenSuffix(payload.activityPushToken),
      });
      await this.replay(payload.deviceId);
    });
  }

  /** Stores a pass's publications as rows, then fans them out to every device once. */
  publish(
    publications: ReadonlyArray<{
      readonly threadId: string;
      readonly state: RelayAgentActivityState | null;
    }>,
    publisher: PublisherSnapshot,
  ): Promise<void> {
    return this.serial(async () => {
      this.publisherSnapshot = publisher;
      if (publications.length === 0) {
        this.save();
        return;
      }
      for (const { threadId, state } of publications) {
        if (state === null) this.rows.delete(threadId);
        else this.rows.set(threadId, state);
      }
      const terminal = publications
        .map((publication) => publication.state)
        .filter(
          (state): state is RelayAgentActivityState => state !== null && isTerminalPhase(state),
        )
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
      const aggregate = this.aggregate(terminal ?? null);
      this.save();
      for (const device of this.devices.values()) {
        const deliveries = chooseDeliveries({
          device,
          aggregate,
          states: publications.map((publication) => publication.state),
          nowMs: this.options.now(),
        });
        for (const delivery of deliveries) await this.deliver(device.deviceId, delivery);
      }
    });
  }

  /** Repaints one device from the current rows, without alerting. */
  private async replay(deviceId: string): Promise<void> {
    const device = this.devices.get(deviceId);
    if (device === undefined) return;
    const deliveries = chooseDeliveries({
      device,
      aggregate: this.aggregate(),
      states: [],
      nowMs: this.options.now(),
      replay: true,
    });
    for (const delivery of deliveries) await this.deliver(deviceId, delivery);
  }

  /** Drops expired rows and ends cards that have had nothing to show for a while. */
  sweep(): Promise<void> {
    return this.serial(async () => {
      const nowMs = this.options.now();
      let changed = false;
      for (const [threadId, state] of this.rows) {
        if (isExpiredAgentActivityState(state, nowMs)) {
          this.rows.delete(threadId);
          changed = true;
        }
      }
      if (changed) this.save();
      if (this.aggregate() !== null) return;
      for (const device of this.devices.values()) {
        const card = device.liveActivity;
        if (!card?.activityPushToken) continue;
        const lastMs = Date.parse(card.lastDeliveryAt ?? card.armedAt ?? device.updatedAt);
        if (!Number.isNaN(lastMs) && nowMs - lastMs < IDLE_CARD_AFTER_MS) continue;
        await this.replay(device.deviceId);
      }
    });
  }

  private async deliver(
    deviceId: string,
    delivery: LiveActivityDelivery | PushDelivery,
  ): Promise<void> {
    const nowMs = this.options.now();
    let result: DeliveryResult;
    if (delivery.kind === "push_notification") {
      result = await this.options.apns.sendPush({
        token: delivery.token,
        notification: delivery.notification,
        nowMs,
      });
    } else {
      const device = this.devices.get(deviceId);
      // A contentless end must not retire a card that newer work now owns.
      if (
        delivery.kind === "live_activity_end" &&
        delivery.aggregate === null &&
        device?.preferences.liveActivitiesEnabled !== false &&
        this.aggregate() !== null
      ) {
        return;
      }
      result = await this.options.apns.sendLiveActivity({
        token: delivery.token,
        event: delivery.kind === "live_activity_end" ? "end" : "update",
        aggregate: delivery.aggregate,
        alert: delivery.alert,
        nowMs,
      });
    }
    this.options.log[result.ok ? "info" : "warn"]("apns delivery", {
      deviceId,
      kind: delivery.kind,
      token: tokenSuffix(delivery.token),
      status: result.status,
      ...(result.reason ? { reason: result.reason } : {}),
      ...(delivery.kind !== "push_notification" && delivery.alert ? { alerted: true } : {}),
    });
    const device = this.devices.get(deviceId);
    if (device === undefined) return;
    const at = new Date(nowMs).toISOString();
    if (result.ok && delivery.kind !== "push_notification") {
      const card = device.liveActivity;
      this.devices.set(deviceId, {
        ...device,
        liveActivity: {
          activityPushToken:
            delivery.kind === "live_activity_end" ? null : (card?.activityPushToken ?? null),
          armedAt: delivery.kind === "live_activity_end" ? null : (card?.armedAt ?? null),
          endedAt: delivery.kind === "live_activity_end" ? at : (card?.endedAt ?? null),
          lastAggregate: delivery.aggregate,
          lastDeliveryAt: at,
        },
      });
      this.save();
    } else if (isPermanentTokenFailure(result)) {
      this.devices.set(
        deviceId,
        delivery.kind === "push_notification"
          ? { ...device, pushToken: device.pushToken === delivery.token ? null : device.pushToken }
          : {
              ...device,
              liveActivity: device.liveActivity
                ? { ...device.liveActivity, activityPushToken: null, armedAt: null, endedAt: at }
                : null,
            },
      );
      this.save();
    }
  }
}

function readState(file: string): PersistedState | null {
  try {
    const parsed = JSON.parse(NodeFS.readFileSync(file, "utf8")) as Partial<PersistedState>;
    if (parsed.version !== 1) return null;
    return {
      version: 1,
      devices: parsed.devices ?? {},
      rows: parsed.rows ?? {},
      publisher: parsed.publisher ?? null,
    };
  } catch {
    return null;
  }
}
