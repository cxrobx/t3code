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
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import type { RelayAgentAwarenessPreferences } from "@t3tools/contracts/relay";
import * as DateTime from "effect/DateTime";
import * as Redacted from "effect/Redacted";

import { CONFIRM_DELAY_MS, Publisher, type ShellView } from "./activity.ts";
import { attentionAggregate, unreadThreadIds } from "./attention.ts";
import { makeApnsSender, type ApnsSender } from "./apns.ts";
import { Bridge } from "./bridge.ts";
import { chooseDeliveries, type DeviceRecord } from "./delivery.ts";
import { makeHttpHandler } from "./http.ts";
import { decodeApnsKey } from "./main.ts";
import { describeRequest } from "./request.ts";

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

const none: ReadonlySet<string> = new Set();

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
      { threadId: ThreadId.make("a"), state: null, wait: null },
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

describe("what the card shows", () => {
  const row = (
    threadId: string,
    phase: "running" | "completed" | "failed" | "waiting_for_input",
  ) => ({
    environmentId,
    threadId: ThreadId.make(threadId),
    projectTitle: "Project",
    threadTitle: threadId,
    modelTitle: "gpt-5",
    headline: "",
    phase,
    updatedAt: iso(START),
    deepLink: `/threads/env-1/${threadId}`,
  });

  it("is absent while threads only work or their results were read", () => {
    expect(
      attentionAggregate([row("a", "running"), row("b", "completed")], none, START),
    ).toBeNull();
  });

  it("lists waits before unread results and leaves working threads out", () => {
    const card = attentionAggregate(
      [row("a", "running"), row("b", "completed"), row("c", "waiting_for_input")],
      new Set(["b"]),
      START,
    );
    expect(card?.activities.map((activity) => activity.threadId)).toEqual(["c", "b"]);
    expect(card?.activeCount).toBe(1);
  });

  it("leaves finished threads off when the device turns them off, keeping waits and failures", () => {
    const rows = [row("a", "completed"), row("b", "failed"), row("c", "waiting_for_input")];
    const unread = new Set(["a", "b"]);
    const card = attentionAggregate(rows, unread, START, false);
    expect(card?.activities.map((activity) => activity.threadId)).toEqual(["c", "b"]);
    expect(attentionAggregate([row("a", "completed")], unread, START, false)).toBeNull();
  });

  it("calls a result unread until the thread is opened after it", () => {
    const done = { latestRunCompletedAt: at(START), latestUserAuthoredMessageAt: at(START - 9) };
    const unread = unreadThreadIds(
      view(
        thread("read", { ...done, lastVisitedAt: at(START + 1) }),
        thread("unread", { ...done, lastVisitedAt: at(START - 1) }),
        thread("never-opened", { ...done, lastVisitedAt: null }),
        thread("scheduled", { latestRunCompletedAt: at(START), lastVisitedAt: null }),
      ),
      START + 2,
    );
    expect([...unread]).toEqual(["unread", "never-opened"]);
  });
});

describe("answering from a notification", () => {
  const wait = { threadId: "a", requestId: "req-1", userOnly: false };
  const requestId = RuntimeRequestId.make("req-1");
  const approval = (detail: string) =>
    describeRequest(
      {
        approvals: [
          {
            requestId,
            requestKind: "command",
            createdAt: iso(START),
            detail,
            responseCapability: "live",
          },
        ],
        userInputs: [],
      },
      wait,
    );

  it("offers Approve only for a command the notification shows whole", () => {
    expect(approval("git push origin main")?.category).toBe("cx_approval");
    expect(approval(`echo ${"x".repeat(700)} && rm -rf ~`)).toMatchObject({
      category: null,
      answer: null,
    });
    expect(approval("ls\n".repeat(20))?.answer).toBeNull();
    expect(approval("rm \u202Etxt.evil")?.answer).toBeNull();
  });

  const question = (overrides: object) =>
    describeRequest(
      {
        approvals: [],
        userInputs: [
          {
            requestId,
            createdAt: iso(START),
            responseCapability: "live",
            dismissible: false,
            questions: [
              {
                id: "q",
                header: "Color",
                question: "Which color?",
                options: [
                  { label: "Red", description: "r" },
                  { label: "Blue", description: "b", value: "blue" },
                ],
                multiSelect: false,
                ...overrides,
              },
            ],
          },
        ],
      },
      wait,
    );

  it("numbers the options and carries their exact values", () => {
    expect(question({})).toEqual({
      body: "Which color?\n1. Red\n2. Blue",
      category: "cx_question_2_reply",
      answer: {
        kind: "question",
        threadId: "a",
        requestId: "req-1",
        questionId: "q",
        options: ["Red", "blue"],
      },
    });
    expect(question({ allowCustomAnswer: false })?.category).toBe("cx_question_2");
    expect(question({ multiSelect: true })?.answer).toBeNull();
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
      const noTitle = await fetch(`${url}/v1/notify`, {
        method: "POST",
        headers,
        body: JSON.stringify({ title: "", body: "x", environmentId: "env-1", threadId: "a" }),
      });
      expect(noTitle.status).toBe(400);
      const notified = await fetch(`${url}/v1/notify`, {
        method: "POST",
        headers,
        body: JSON.stringify({ title: "T3", body: "x", environmentId: "env-1", threadId: "a" }),
      });
      expect(await notified.json()).toEqual({ ok: true, sent: 1 });
    });
  });
});

describe("notify from a service on the mini", () => {
  it("sends one alert per iOS device that wants notifications, opening the thread", async () => {
    const pushes: Array<{ token: string; notification: unknown }> = [];
    const apns: ApnsSender = {
      sendLiveActivity: async () => ({ ok: true, status: 200 }),
      sendPush: async ({ token, notification }) => {
        pushes.push({ token, notification });
        return { ok: true, status: 200 };
      },
      close: async () => {},
    };
    const bridge = new Bridge({
      stateFile: null,
      apns,
      log: { info: () => {}, warn: () => {} },
      now: () => START,
    });
    const device = (deviceId: string, extra: object) =>
      bridge.registerDevice({
        deviceId,
        label: deviceId,
        platform: "ios",
        iosMajorVersion: 26,
        pushToken: `${deviceId}-token`,
        preferences,
        ...extra,
      });
    await device("duo", {});
    await device("muted", { preferences: { ...preferences, notificationsEnabled: false } });
    await device("tokenless", { pushToken: null });
    const sent = await bridge.notify({
      title: "T3",
      body: "Sent to Home: a reason",
      environmentId: "env 1",
      threadId: "thread-9",
    });
    expect(sent).toBe(1);
    expect(pushes).toEqual([
      {
        token: "duo-token",
        notification: {
          title: "T3",
          body: "Sent to Home: a reason",
          environmentId: "env 1",
          threadId: "thread-9",
          deepLink: "/threads/env%201/thread-9",
        },
      },
    ]);
    // A share that failed before a thread existed still reaches him; the tap opens the app.
    await bridge.notify({ title: "T3", body: "It failed", environmentId: "", threadId: "" });
    expect(pushes[1]?.notification).toMatchObject({ threadId: "", deepLink: "/" });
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
      readRequest: async (wait) => ({
        body: "Which one?\n1. Red",
        category: "cx_question_1",
        answer: {
          kind: "question",
          threadId: wait.threadId,
          requestId: wait.requestId,
          questionId: "q",
          options: ["Red"],
        },
      }),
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
        pushToStartToken: "d".repeat(64),
        preferences,
      });
      await bridge.registerLiveActivity({ deviceId: "duo", activityPushToken: "b".repeat(64) });

      await bridge.publish(publisher.pass(view(thread("a")), now), publisher.snapshot(), none);
      now += 20_000;
      const waiting = thread("a", {
        pendingRuntimeRequest: {
          id: RuntimeRequestId.make("req-1"),
          kind: "user_input",
          createdAt: at(now - 1_000),
        },
        updatedAt: at(now - 1_000),
      });
      await bridge.publish(publisher.pass(view(waiting), now), publisher.snapshot(), none);

      const liveActivity = received.filter((r) => r.headers["apns-push-type"] === "liveactivity");
      const alerts = received.filter((r) => r.headers["apns-push-type"] === "alert");
      for (const request of received) {
        expect(request.headers[":path"]).toMatch(/^\/3\/device\/[abcd]{64}$/);
        expect(String(request.headers.authorization)).toMatch(/^bearer [\w-]+\.[\w-]+\.[\w-]+$/);
      }
      type Card = {
        aps: { event: string; alert?: unknown; "content-state": { name: string; props: string } };
      };
      const cards = liveActivity.map((request) => request.body as Card);
      // The running thread ends the Duo's card; the wait starts one where iOS allows it.
      expect(cards.map((card) => card.aps.event)).toEqual(["end", "start"]);
      // iOS can ignore an end with no content-state, leaving the card up; it also leaves at once.
      expect(cards[0]?.aps).toMatchObject({
        "dismissal-date": Math.floor((START + 2_000) / 1_000),
      });
      expect(JSON.parse(cards[0]!.aps["content-state"].props)).toMatchObject({
        activeCount: 0,
        activities: [],
      });
      expect(liveActivity[1]?.headers[":path"]).toBe(`/3/device/${"d".repeat(64)}`);
      expect(liveActivity[1]?.headers["apns-topic"]).toBe("app.cxcode.push-type.liveactivity");
      expect(cards[1]?.aps).toMatchObject({
        "attributes-type": "LiveActivityAttributes",
        attributes: {},
        alert: { title: "Thread a", body: "Input: Project" },
      });
      expect(cards[1]?.aps["content-state"].name).toBe("AgentActivity");
      expect(JSON.parse(cards[1]!.aps["content-state"].props)).toMatchObject({
        activeCount: 1,
        activities: [{ threadId: "a", phase: "waiting_for_input", status: "Input" }],
      });
      // Both devices get the alert, with or without a card, and it carries the answer buttons.
      expect(alerts).toHaveLength(2);
      expect(alerts[0]?.headers["apns-topic"]).toBe("app.cxcode");
      expect(alerts[0]?.body).toMatchObject({
        aps: {
          alert: { title: "Thread a", subtitle: "Input: Project", body: "Which one?\n1. Red" },
          category: "cx_question_1",
          sound: "default",
          "thread-id": "env-1/a",
        },
        body: {
          environmentId: "env-1",
          threadId: "a",
          deepLink: "/threads/env-1/a",
          cxAnswer: { requestId: "req-1", options: ["Red"] },
        },
      });

      // A retitle republishes the same wait: no second alert and, with the start pending, no card.
      const before = received.length;
      await bridge.publish(
        publisher.pass(view({ ...waiting, title: "Renamed" }), now),
        publisher.snapshot(),
        none,
      );
      expect(received).toHaveLength(before);
    } finally {
      await apns.close();
      apnsServer.close();
    }
  });
});
