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
  sanitizeApnsNotificationPayload,
} from "../../agentActivity/agentActivityPayloads.ts";
import type { Publication, PublisherSnapshot } from "./activity.ts";
import type { ApnsSender, DeliveryResult } from "./apns.ts";
import {
  attentionAggregate,
  attentionKeys,
  isWaitingPhase,
  type CardAggregate,
} from "./attention.ts";
import {
  chooseDeliveries,
  isPermanentTokenFailure,
  type DeviceRecord,
  type LiveActivityDelivery,
  type PushDelivery,
} from "./delivery.ts";
import type { RequestAlert, WaitRef } from "./request.ts";

const MAX_REMEMBERED_WAITS = 200;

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

export interface NotifyRequest {
  readonly title: string;
  readonly body: string;
  readonly environmentId: string;
  readonly threadId: string;
}

export interface BridgeLog {
  readonly info: (message: string, fields?: Record<string, unknown>) => void;
  readonly warn: (message: string, fields?: Record<string, unknown>) => void;
}

export interface BridgeOptions {
  readonly stateFile: string | null;
  readonly apns: ApnsSender;
  readonly log: BridgeLog;
  readonly now: () => number;
  /** Reads what a wait asks; without it, or when it fails, the alert only opens the thread. */
  readonly readRequest?: (wait: WaitRef) => Promise<RequestAlert | null>;
}

const tokenSuffix = (token: string) => token.slice(-6);

export class Bridge {
  private devices: Map<string, DeviceRecord>;
  private rows: Map<string, RelayAgentActivityState>;
  private publisherSnapshot: PublisherSnapshot | null;
  /** Null until the first shell view, so a restart never ends a card it knows nothing about. */
  private unread: ReadonlySet<string> | null = null;
  private readonly alertedWaits = new Set<string>();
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

  /** Everything active, for the Home Screen widget. */
  snapshot(): RelayAgentActivitySnapshotResponse {
    return {
      aggregate: makeAggregateState({
        activeStates: [...this.rows.values()],
        terminalState: null,
        nowMs: this.options.now(),
      }),
    };
  }

  private card(device: DeviceRecord): CardAggregate | null {
    return attentionAggregate(
      [...this.rows.values()],
      this.unread ?? new Set(),
      this.options.now(),
      device.preferences.liveActivityShowsFinished !== false,
    );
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
        pushToStartToken:
          (payload.platform === "ios" ? payload.pushToStartToken : undefined) ??
          existing?.pushToStartToken ??
          null,
        pendingCard: existing?.pendingCard ?? null,
        shownKeys: existing?.shownKeys ?? [],
        preferences: payload.preferences,
        updatedAt: now,
        liveActivity: existing?.liveActivity ?? null,
      });
      this.save();
      this.options.log.info("device registered", {
        deviceId: payload.deviceId,
        hasPushToken: pushToken !== null,
        startsCards: this.devices.get(payload.deviceId)?.pushToStartToken != null,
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
        pendingCard: null,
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
        ...(device.pendingCard
          ? { afterStartMs: this.options.now() - Date.parse(device.pendingCard.startedAt) }
          : {}),
      });
      await this.replay(payload.deviceId);
    });
  }

  /**
   * Stores a pass's publications as rows, then fans out to every device: the card follows what is
   * waiting or unread, and each publication that warrants one sends its own alert.
   */
  publish(
    publications: ReadonlyArray<Publication>,
    publisher: PublisherSnapshot,
    unread: ReadonlySet<string>,
  ): Promise<void> {
    return this.serial(async () => {
      this.publisherSnapshot = publisher;
      this.unread = unread;
      for (const { threadId, state } of publications) {
        if (state === null) this.rows.delete(threadId);
        else this.rows.set(threadId, state);
      }
      if (publications.length > 0) this.save();
      const alerting = publications.filter((publication) => this.isNewWait(publication));
      await this.fanOut(alerting);
    });
  }

  /**
   * A message about one thread from another service on the mini (T3 Inbox: "Sent to Home: …"), sent
   * as an ordinary alert so a tap opens the thread. Returns how many devices it went to.
   */
  notify(input: NotifyRequest): Promise<number> {
    return this.serial(async () => {
      const notification = sanitizeApnsNotificationPayload({
        title: input.title,
        body: input.body,
        environmentId: input.environmentId,
        threadId: input.threadId,
        // No thread (a share that failed before one existed): the tap opens the app.
        deepLink:
          input.environmentId && input.threadId
            ? `/threads/${encodeURIComponent(input.environmentId)}/${encodeURIComponent(input.threadId)}`
            : "/",
      });
      let sent = 0;
      for (const device of this.devices.values()) {
        if (device.platform !== "ios" || !device.pushToken) continue;
        if (!device.preferences.notificationsEnabled) continue;
        await this.deliver(device.deviceId, {
          kind: "push_notification",
          token: device.pushToken,
          notification,
        });
        sent += 1;
      }
      return sent;
    });
  }

  /** A retitled thread is published again; the same request must not ring twice. */
  private isNewWait({ state, wait }: Publication): boolean {
    if (!isWaitingPhase(state?.phase) || !wait) return true;
    if (this.alertedWaits.has(wait.requestId)) return false;
    this.alertedWaits.add(wait.requestId);
    if (this.alertedWaits.size > MAX_REMEMBERED_WAITS) {
      this.alertedWaits.delete(this.alertedWaits.values().next().value!);
    }
    return true;
  }

  private async fanOut(publications: ReadonlyArray<Publication>): Promise<void> {
    const requests = new Map<string, Promise<RequestAlert | null>>();
    for (const device of this.devices.values()) {
      const deliveries = chooseDeliveries({
        device,
        aggregate: this.card(device),
        states: publications.map((publication) => publication.state),
        nowMs: this.options.now(),
      });
      for (const delivery of deliveries) {
        if (delivery.kind !== "push_notification") {
          await this.deliver(device.deviceId, delivery);
          continue;
        }
        const { threadId } = delivery.notification;
        const wait = publications.find((publication) => publication.threadId === threadId)?.wait;
        if (wait && !requests.has(threadId)) requests.set(threadId, this.describe(wait));
        await this.deliver(device.deviceId, delivery, (await requests.get(threadId)) ?? null);
      }
    }
  }

  private async describe(wait: WaitRef): Promise<RequestAlert | null> {
    try {
      return (await this.options.readRequest?.(wait)) ?? null;
    } catch (error) {
      this.options.log.warn("could not read the request behind an alert", {
        error: (error instanceof Error ? error.message : String(error)).slice(0, 200),
      });
      return null;
    }
  }

  /** Brings one device's card up to date, without alerting. */
  private async replay(deviceId: string): Promise<void> {
    const device = this.devices.get(deviceId);
    if (device === undefined || this.unread === null) return;
    const deliveries = chooseDeliveries({
      device,
      aggregate: this.card(device),
      states: [],
      nowMs: this.options.now(),
    });
    for (const delivery of deliveries) await this.deliver(deviceId, delivery);
  }

  /** Drops expired rows and takes results that aged out off the cards. */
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
      for (const deviceId of this.devices.keys()) await this.replay(deviceId);
    });
  }

  private async deliver(
    deviceId: string,
    delivery: LiveActivityDelivery | PushDelivery,
    request: RequestAlert | null = null,
  ): Promise<void> {
    const nowMs = this.options.now();
    let result: DeliveryResult;
    if (delivery.kind === "push_notification") {
      result = await this.options.apns.sendPush({
        token: delivery.token,
        notification: delivery.notification,
        request,
        nowMs,
      });
    } else {
      result = await this.options.apns.sendLiveActivity({
        token: delivery.token,
        event:
          delivery.kind === "live_activity_end"
            ? "end"
            : delivery.kind === "live_activity_start"
              ? "start"
              : "update",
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
      ...(delivery.kind === "push_notification" ? { category: request?.category ?? null } : {}),
    });
    const device = this.devices.get(deviceId);
    if (device === undefined) return;
    const at = new Date(nowMs).toISOString();
    if (result.ok && delivery.kind === "live_activity_start") {
      this.devices.set(deviceId, {
        ...device,
        pendingCard: { startedAt: at },
        shownKeys: delivery.aggregate ? attentionKeys(delivery.aggregate) : [],
      });
      this.save();
    } else if (result.ok && delivery.kind !== "push_notification") {
      const card = device.liveActivity;
      this.devices.set(deviceId, {
        ...device,
        shownKeys: delivery.aggregate ? attentionKeys(delivery.aggregate) : [],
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
          : delivery.kind === "live_activity_start"
            ? { ...device, pushToStartToken: null }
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
