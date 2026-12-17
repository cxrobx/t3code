// CX fork: sends through the relay's own ApnsClient (request shapes, topics, JWT), with a fetch
// built on node:http2 in place of the Worker's.
import * as NodeHttp2 from "node:http2";

import type { RelayAgentActivityAggregateState } from "@t3tools/contracts/relay";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Redacted from "effect/Redacted";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

import type { ApnsEnvironment } from "../../Config.ts";
import * as ApnsClient from "../../agentActivity/ApnsClient.ts";
import * as ApnsProviderTokens from "../../agentActivity/ApnsProviderTokens.ts";
import type {
  ApnsLiveActivityAlert,
  ApnsNotificationPayload,
} from "../../agentActivity/apnsDeliveryJobs.ts";
import { clearedCard } from "./attention.ts";
import type { RequestAlert } from "./request.ts";

export interface ApnsSettings {
  readonly teamId: string;
  readonly keyId: string;
  readonly privateKey: Redacted.Redacted<string>;
  readonly bundleId: string;
  readonly environment: ApnsEnvironment;
  /** Tests only: send every request to this origin (h2c for http:) instead of Apple's. */
  readonly originOverride?: string | undefined;
}

export interface DeliveryResult {
  readonly ok: boolean;
  readonly status: number;
  readonly reason?: string;
}

export interface ApnsSender {
  readonly sendLiveActivity: (input: {
    readonly token: string;
    readonly event: "start" | "update" | "end";
    readonly aggregate: RelayAgentActivityAggregateState | null;
    readonly alert: ApnsLiveActivityAlert | null;
    readonly nowMs: number;
  }) => Promise<DeliveryResult>;
  readonly sendPush: (input: {
    readonly token: string;
    readonly notification: ApnsNotificationPayload;
    /** The request behind a wait: what it asks, and the buttons that answer it. */
    readonly request?: RequestAlert | null;
    readonly nowMs: number;
  }) => Promise<DeliveryResult>;
  readonly close: () => Promise<void>;
}

type Aps = { readonly aps: Record<string, unknown> } & Record<string, unknown>;

/** The relay never starts a card remotely; expo-widgets' attributes are its LiveActivityAttributes. */
function startPayload(payload: unknown, input: { readonly alert: ApnsLiveActivityAlert | null }) {
  const { aps, ...rest } = payload as Aps;
  return {
    ...rest,
    aps: {
      ...aps,
      event: "start",
      "attributes-type": "LiveActivityAttributes",
      attributes: {},
      "input-push-token": 1,
      // No sound: the thread's own alert push rings, when he asked for one.
      alert: input.alert ?? { title: "CX Code", body: "Needs you" },
    },
  };
}

/** An end with content, removed at once: the relay's default keeps an ended card up for minutes. */
function endPayload(payload: unknown, nowEpochSeconds: number) {
  const { aps, ...rest } = payload as Aps;
  return { ...rest, aps: { ...aps, "dismissal-date": nowEpochSeconds } };
}

function withRequest<R extends { readonly payload: unknown }>(
  push: R,
  input: { readonly notification: ApnsNotificationPayload; readonly request?: RequestAlert | null },
): R {
  const { request, notification } = input;
  if (!request) return push;
  const payload = push.payload as Aps & { readonly body: Record<string, unknown> };
  return {
    ...push,
    payload: {
      ...payload,
      aps: {
        ...payload.aps,
        alert: { title: notification.title, subtitle: notification.body, body: request.body },
        ...(request.category === null ? {} : { category: request.category }),
      },
      body: {
        ...payload.body,
        ...(request.answer === null ? {} : { cxAnswer: request.answer }),
      },
    },
  };
}

const REQUEST_TIMEOUT_MS = 15_000;

/** A fetch over one reused HTTP/2 session per origin, enough for ApnsClient's JSON POSTs. */
export function makeHttp2Fetch(originOverride?: string) {
  const sessions = new Map<string, NodeHttp2.ClientHttp2Session>();
  const sessionFor = (origin: string) => {
    const existing = sessions.get(origin);
    if (existing && !existing.closed && !existing.destroyed) return existing;
    const session = NodeHttp2.connect(origin);
    // Errors surface on the request; an idle session is closed so a dead socket is never reused.
    session.on("error", () => sessions.delete(origin));
    session.on("close", () => sessions.delete(origin));
    session.setTimeout(5 * 60_000, () => session.close());
    sessions.set(origin, session);
    return session;
  };

  const fetch = (input: string | URL | Request, init?: RequestInit): Promise<Response> =>
    new Promise((resolve, reject) => {
      const url = new URL(
        typeof input === "string" ? input : "href" in input ? input.href : input.url,
      );
      const headers: Record<string, string> = {};
      new Headers(init?.headers).forEach((value, key) => {
        headers[key] = value;
      });
      const body = init?.body;
      if (body != null && typeof body !== "string" && !(body instanceof Uint8Array)) {
        reject(new TypeError("http2 fetch sends only string or byte bodies"));
        return;
      }
      let request: NodeHttp2.ClientHttp2Stream;
      try {
        request = sessionFor(originOverride ?? url.origin).request({
          ...headers,
          ":method": init?.method ?? "GET",
          ":path": `${url.pathname}${url.search}`,
        });
      } catch (error) {
        reject(error);
        return;
      }
      const abort = () => request.close(NodeHttp2.constants.NGHTTP2_CANCEL);
      init?.signal?.addEventListener("abort", abort, { once: true });
      request.setTimeout(REQUEST_TIMEOUT_MS, () => {
        request.close(NodeHttp2.constants.NGHTTP2_CANCEL);
        reject(new Error("APNs request timed out"));
      });
      request.on("response", (responseHeaders) => {
        const status = Number(responseHeaders[":status"] ?? 0);
        const chunks: Buffer[] = [];
        request.on("data", (chunk: Buffer) => chunks.push(chunk));
        request.on("end", () => {
          init?.signal?.removeEventListener("abort", abort);
          const out = new Headers();
          for (const [key, value] of Object.entries(responseHeaders)) {
            if (key.startsWith(":") || value === undefined) continue;
            out.set(key, Array.isArray(value) ? value.join(", ") : String(value));
          }
          const nullBody = status === 204 || status === 304;
          resolve(new Response(nullBody ? null : Buffer.concat(chunks), { status, headers: out }));
        });
      });
      request.on("error", reject);
      request.end(body ?? undefined);
    });

  const close = () => {
    for (const session of sessions.values()) session.close();
    sessions.clear();
  };
  return { fetch: fetch as typeof globalThis.fetch, close };
}

export function makeApnsSender(settings: ApnsSettings): ApnsSender {
  const http2 = makeHttp2Fetch(settings.originOverride);
  const runtime = ManagedRuntime.make(
    ApnsClient.layer.pipe(
      Layer.provide(ApnsProviderTokens.layer),
      Layer.provide(FetchHttpClient.layer),
    ),
  );
  const credentials = {
    teamId: settings.teamId,
    keyId: settings.keyId,
    privateKey: settings.privateKey,
    bundleId: settings.bundleId,
    environment: settings.environment,
  };
  const run = (
    effect: Effect.Effect<DeliveryResult, ApnsClient.ApnsError, ApnsClient.ApnsClient>,
  ) =>
    runtime.runPromise(
      effect.pipe(
        Effect.provideService(FetchHttpClient.Fetch, http2.fetch),
        Effect.catch((error) =>
          Effect.succeed<DeliveryResult>({
            ok: false,
            status: 0,
            reason: error.message,
          }),
        ),
      ),
    );

  return {
    sendLiveActivity: (input) =>
      run(
        Effect.gen(function* () {
          const apns = yield* ApnsClient.ApnsClient;
          const nowEpochSeconds = Math.floor(input.nowMs / 1_000);
          const base = {
            token: input.token,
            nowEpochSeconds,
            nowIso: DateTime.formatIso(DateTime.makeUnsafe(input.nowMs)),
            alert: input.alert,
          };
          const request =
            input.event === "end"
              ? apns.makeLiveActivityRequest({
                  ...base,
                  event: "end",
                  state: input.aggregate ?? clearedCard(base.nowIso),
                })
              : input.aggregate === null
                ? null
                : apns.makeLiveActivityRequest({
                    ...base,
                    event: "update",
                    state: input.aggregate,
                  });
          if (request !== null && input.event === "start") {
            return yield* apns.sendLiveActivityRequest({
              credentials,
              request: {
                ...request,
                priority: "10",
                payload: startPayload(request.payload, input),
              },
              issuedAtUnixSeconds: nowEpochSeconds,
            });
          }
          if (request === null) return { ok: false, status: 0, reason: "update without content" };
          return yield* apns.sendLiveActivityRequest({
            credentials,
            request:
              input.event === "end"
                ? { ...request, payload: endPayload(request.payload, nowEpochSeconds) }
                : request,
            issuedAtUnixSeconds: nowEpochSeconds,
          });
        }),
      ),
    sendPush: (input) =>
      run(
        Effect.gen(function* () {
          const apns = yield* ApnsClient.ApnsClient;
          return yield* apns.sendPushNotificationRequest({
            credentials,
            request: withRequest(
              apns.makePushNotificationRequest({
                token: input.token,
                notification: input.notification,
              }),
              input,
            ),
            issuedAtUnixSeconds: Math.floor(input.nowMs / 1_000),
          });
        }),
      ),
    close: async () => {
      http2.close();
      await runtime.dispose();
    },
  };
}
