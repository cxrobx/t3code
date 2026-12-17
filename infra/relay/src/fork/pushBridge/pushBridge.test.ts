// oxlint-disable effecttsgo/node-builtin-import -- The end-to-end test runs a fake APNs over node:http2 and the bridge API over node:http.
// oxlint-disable effecttsgo/global-fetch -- These tests call the bridge API over plain HTTP, as the phone does.
import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";
import * as NodeHttp2 from "node:http2";

import { describe, expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  ProjectId,
  RuntimeRequestId,
  ThreadId,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import type { RelayAgentAwarenessPreferences } from "@t3tools/contracts/relay";
import * as DateTime from "effect/DateTime";
import * as Redacted from "effect/Redacted";

import { CONFIRM_DELAY_MS, Publisher, type ShellView } from "./activity.ts";
import { makeApnsSender, type ApnsSender } from "./apns.ts";
import { Bridge } from "./bridge.ts";
import { chooseDeliveries, type DeviceRecord } from "./delivery.ts";
import { makeHttpHandler } from "./http.ts";
import { decodeApnsKey } from "./main.ts";

const environmentId = EnvironmentId.make("env-1");
const projectId = ProjectId.make("project-1");
const START = Date.parse("2026-12-16T12:00:00.000Z");
const at = (ms: number) => DateTime.makeUnsafe(ms);
const iso = (ms: number) => DateTime.formatIso(at(ms));

function thread(
  id: string,
  overrides: Partial<Record<keyof OrchestrationV2ThreadShell, unknown>> = {},
): OrchestrationV2ThreadShell {
  const base = {
    id: ThreadId.make(id),
    projectId,
    title: `Thread ${id}`,
    modelSelection: { instanceId: "codex", model: "gpt-5" },
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: ThreadId.make(id) },
    status: "running",
    activityRunStatus: "running",
    pendingRuntimeRequest: null,
    pendingBackgroundTasks: [],
    settledOverride: null,
    archivedAt: null,
    latestRunId: "run-1",
    latestRunCompletedAt: null,
    updatedAt: at(START + 1_000),
  };
  return { ...base, ...overrides } as unknown as OrchestrationV2ThreadShell;
}

const view = (...threads: OrchestrationV2ThreadShell[]): ShellView => ({
  environmentId,
  threads,
  projects: [{ id: projectId, title: "Project" }],
});

const preferences: RelayAgentAwarenessPreferences = {
  notificationsEnabled: true,
  liveActivitiesEnabled: true,
  notifyOnApproval: true,
  notifyOnInput: true,
  notifyOnCompletion: true,
  notifyOnFailure: true,
};

describe("push bridge publisher", () => {
  it("publishes a running thread once and skips unchanged passes", () => {
    const publisher = new Publisher(START);
    const first = publisher.pass(view(thread("a")), START + 2_000);
    expect(first.map((p) => p.state?.phase)).toEqual(["running"]);
    expect(first[0]?.state?.deepLink).toBe("/threads/env-1/a");
    expect(
      publisher.pass(view(thread("a", { updatedAt: at(START + 3_000) })), START + 3_000),
    ).toEqual([]);
  });

  it("holds a completion for the confirmation window, then publishes it", () => {
    const publisher = new Publisher(START);
    publisher.pass(view(thread("a")), START + 2_000);
    const done = thread("a", {
      status: "completed",
      activityRunStatus: null,
      latestRunCompletedAt: at(START + 4_000),
    });
    expect(publisher.pass(view(done), START + 4_000)).toEqual([]);
    expect(publisher.nextDeadline()).toBe(START + 4_000 + CONFIRM_DELAY_MS);
    const published = publisher.pass(view(done), START + 4_000 + CONFIRM_DELAY_MS);
    expect(published.map((p) => p.state?.phase)).toEqual(["completed"]);
  });

  it("never announces a completion from before it started", () => {
    const publisher = new Publisher(START);
    const old = thread("a", {
      status: "completed",
      activityRunStatus: null,
      latestRunCompletedAt: at(START - 60_000),
    });
    publisher.pass(view(old), START + 1_000);
    expect(publisher.pass(view(old), START + 1_000 + CONFIRM_DELAY_MS)).toEqual([]);
  });

  it("clears an archived thread's row after the confirmation window", () => {
    const publisher = new Publisher(START);
    publisher.pass(view(thread("a")), START + 2_000);
    expect(publisher.pass(view(), START + 3_000)).toEqual([]);
    expect(publisher.pass(view(), START + 3_000 + CONFIRM_DELAY_MS)).toEqual([
      { threadId: ThreadId.make("a"), state: null },
    ]);
    expect(publisher.pass(view(), START + 20_000)).toEqual([]);
  });

  it("keeps a wait's first time while the thread keeps updating", () => {
    const publisher = new Publisher(START);
    const request = {
      id: RuntimeRequestId.make("req-1"),
      kind: "dynamic_tool_call",
      createdAt: at(START + 1_500),
    };
    const waiting = (ms: number) =>
      thread("a", { pendingRuntimeRequest: request, updatedAt: at(ms) });
    const first = publisher.pass(view(waiting(START + 2_000)), START + 2_000);
    expect(first[0]?.state).toMatchObject({
      phase: "waiting_for_approval",
      updatedAt: iso(START + 2_000),
    });
    expect(publisher.pass(view(waiting(START + 9_000)), START + 9_000)).toEqual([]);
  });

  it("raises a subagent's user-only card on its top-level thread", () => {
    const publisher = new Publisher(START);
    const parent = thread("parent", { status: "completed", activityRunStatus: null });
    const child = thread("child", {
      lineage: {
        parentThreadId: ThreadId.make("parent"),
        relationshipToParent: "subagent",
        rootThreadId: ThreadId.make("parent"),
      },
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("secret-1"),
        kind: "user_input",
        createdAt: at(START + 1_500),
        userOnly: true,
      },
      updatedAt: at(START + 2_500),
    });
    const published = publisher.pass(view(parent, child), START + 3_000);
    expect(published).toHaveLength(1);
    expect(published[0]).toMatchObject({
      threadId: "parent",
      state: { phase: "waiting_for_input", updatedAt: iso(START + 2_500) },
    });
  });

  it("renews a working thread's time on the heartbeat", () => {
    const publisher = new Publisher(START);
    publisher.pass(view(thread("a")), START + 2_000);
    publisher.markHeartbeat();
    const renewed = publisher.pass(view(thread("a")), START + 300_000);
    expect(renewed[0]?.state).toMatchObject({ phase: "running", updatedAt: iso(START + 300_000) });
  });
});

const device = (overrides: Partial<DeviceRecord> = {}): DeviceRecord => ({
  deviceId: "duo",
  label: "iPhone Duo",
  platform: "ios",
  appVersion: "2.6.2",
  pushToken: "push-token",
  preferences,
  updatedAt: iso(START),
  liveActivity: null,
  ...overrides,
});

describe("push bridge delivery choice", () => {
  const state = {
    environmentId,
    threadId: ThreadId.make("a"),
    projectTitle: "Project",
    threadTitle: "Fix the build",
    modelTitle: "gpt-5",
    headline: "Approval needed",
    phase: "waiting_for_approval" as const,
    updatedAt: iso(START),
    deepLink: "/threads/env-1/a",
  };

  it("sends an alert push when the device has no Live Activity", () => {
    const deliveries = chooseDeliveries({
      device: device(),
      aggregate: null,
      states: [state],
      nowMs: START,
    });
    expect(deliveries).toEqual([
      {
        kind: "push_notification",
        token: "push-token",
        notification: expect.objectContaining({
          title: "Fix the build",
          body: "Approval: Project",
          deepLink: "/threads/env-1/a",
        }),
      },
    ]);
  });

  it("respects the device's notification choices", () => {
    const quiet = device({ preferences: { ...preferences, notifyOnApproval: false } });
    expect(
      chooseDeliveries({ device: quiet, aggregate: null, states: [state], nowMs: START }),
    ).toEqual([]);
  });
});

describe("push bridge API", () => {
  const token = "t".repeat(40);

  async function withServer(run: (url: string, bridge: Bridge) => Promise<void>) {
    const apns: ApnsSender = {
      sendLiveActivity: async () => ({ ok: true, status: 200 }),
      sendPush: async () => ({ ok: true, status: 200 }),
      close: async () => {},
    };
    const log = { info: () => {}, warn: () => {} };
    const bridge = new Bridge({ stateFile: null, apns, log, now: () => START });
    const server = NodeHttp.createServer(
      makeHttpHandler({ bridge, token, log, health: () => ({}) }),
    );
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as { port: number };
    try {
      await run(`http://127.0.0.1:${port}`, bridge);
    } finally {
      server.close();
    }
  }

  it("refuses requests without the bridge token", async () => {
    await withServer(async (url) => {
      expect((await fetch(`${url}/v1/agent-activity`)).status).toBe(401);
      const wrong = await fetch(`${url}/v1/agent-activity`, {
        headers: { authorization: `Bearer ${"x".repeat(40)}` },
      });
      expect(wrong.status).toBe(401);
      const right = await fetch(`${url}/v1/agent-activity`, {
        headers: { authorization: `Bearer ${token}` },
      });
      expect(right.status).toBe(200);
      expect(await right.json()).toEqual({ aggregate: null });
    });
  });

  it("validates registrations and reports unknown devices", async () => {
    await withServer(async (url, bridge) => {
      const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
      const bad = await fetch(`${url}/v1/devices`, { method: "POST", headers, body: "{}" });
      expect(bad.status).toBe(400);
      const orphan = await fetch(`${url}/v1/live-activities`, {
        method: "POST",
        headers,
        body: JSON.stringify({ deviceId: "duo", activityPushToken: "la" }),
      });
      expect(orphan.status).toBe(404);
      const ok = await fetch(`${url}/v1/devices`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          deviceId: "duo",
          label: "iPhone Duo",
          platform: "ios",
          iosMajorVersion: 26,
          pushToken: "abc",
          preferences,
        }),
      });
      expect(ok.status).toBe(200);
      expect(bridge.deviceCount()).toBe(1);
    });
  });
});

describe("push bridge end to end", () => {
  it("delivers Live Activity updates and alert pushes in the relay's APNs shapes", async () => {
    const received: Array<{ headers: NodeHttp2.IncomingHttpHeaders; body: unknown }> = [];
    const apnsServer = NodeHttp2.createServer();
    apnsServer.on("stream", (stream, headers) => {
      const chunks: Buffer[] = [];
      stream.on("data", (chunk: Buffer) => chunks.push(chunk));
      stream.on("end", () => {
        received.push({ headers, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) });
        stream.respond({ ":status": 200, "apns-id": "id-1" });
        stream.end();
      });
    });
    await new Promise<void>((resolve) => apnsServer.listen(0, "127.0.0.1", resolve));
    const { port } = apnsServer.address() as { port: number };
    const pem = NodeCrypto.generateKeyPairSync("ec", { namedCurve: "P-256" })
      .privateKey.export({ format: "pem", type: "pkcs8" })
      .toString();
    // The Keychain stores the .p8 base64-encoded.
    const stored = Buffer.from(pem).toString("base64");
    const apns = makeApnsSender({
      teamId: "TEAM123456",
      keyId: "KEY1234567",
      privateKey: Redacted.make(decodeApnsKey(stored)),
      bundleId: "app.cxcode",
      environment: "sandbox",
      originOverride: `http://127.0.0.1:${port}`,
    });
    let now = START + 2_000;
    const bridge = new Bridge({
      stateFile: null,
      apns,
      log: { info: () => {}, warn: () => {} },
      now: () => now,
    });
    const publisher = new Publisher(START);
    try {
      await bridge.registerDevice({
        deviceId: "duo",
        label: "iPhone Duo",
        platform: "ios",
        iosMajorVersion: 26,
        pushToken: "a".repeat(64),
        preferences,
      });
      await bridge.registerDevice({
        deviceId: "ipad",
        label: "iPad",
        platform: "ios",
        iosMajorVersion: 26,
        pushToken: "c".repeat(64),
        preferences,
      });
      await bridge.registerLiveActivity({ deviceId: "duo", activityPushToken: "b".repeat(64) });

      await bridge.publish(publisher.pass(view(thread("a")), now), publisher.snapshot());
      now += 20_000;
      const waiting = thread("a", {
        pendingRuntimeRequest: {
          id: RuntimeRequestId.make("req-1"),
          kind: "user_input",
          createdAt: at(now - 1_000),
        },
        updatedAt: at(now - 1_000),
      });
      await bridge.publish(publisher.pass(view(waiting), now), publisher.snapshot());

      const liveActivity = received.filter((r) => r.headers["apns-push-type"] === "liveactivity");
      const alerts = received.filter((r) => r.headers["apns-push-type"] === "alert");
      expect(liveActivity).toHaveLength(2);
      for (const request of received) {
        expect(request.headers[":path"]).toMatch(/^\/3\/device\/[abc]{64}$/);
        expect(String(request.headers.authorization)).toMatch(/^bearer [\w-]+\.[\w-]+\.[\w-]+$/);
      }
      expect(liveActivity[0]?.headers["apns-topic"]).toBe("app.cxcode.push-type.liveactivity");
      const last = liveActivity[1]?.body as {
        aps: { event: string; alert?: unknown; "content-state": { name: string; props: string } };
      };
      expect(last.aps.event).toBe("update");
      expect(last.aps.alert).toEqual({
        title: "Thread a",
        body: "Input: Project",
        sound: "default",
      });
      expect(last.aps["content-state"].name).toBe("AgentActivity");
      expect(JSON.parse(last.aps["content-state"].props)).toMatchObject({
        activeCount: 1,
        activities: [{ threadId: "a", phase: "waiting_for_input", status: "Input" }],
      });
      // The iPad has no card, so it gets the fallback alert, on the app's own topic.
      expect(alerts).toHaveLength(1);
      expect(alerts[0]?.headers["apns-topic"]).toBe("app.cxcode");
      expect(alerts[0]?.headers[":path"]).toBe(`/3/device/${"c".repeat(64)}`);
      expect(alerts[0]?.body).toMatchObject({
        aps: { alert: { title: "Thread a", body: "Input: Project" }, "thread-id": "env-1/a" },
        body: { environmentId: "env-1", threadId: "a", deepLink: "/threads/env-1/a" },
      });
    } finally {
      await apns.close();
      apnsServer.close();
    }
  });
});
