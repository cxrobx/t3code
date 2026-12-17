import { ManagedRelay } from "@t3tools/client-runtime/relay";
import {
  RelayAgentActivitySnapshotResponse,
  RelayMobileDeviceNotRegisteredError,
} from "@t3tools/contracts/relay";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";

/**
 * CX fork: push and Live Activities from the CX Code push bridge on the Mac mini
 * (infra/relay/src/fork/pushBridge) instead of T3's relay, which only signs for the official app.
 * The bridge takes the relay's device and Live Activity registrations, so only the four mobile
 * calls of the managed relay client move; everything else keeps upstream's code.
 */
export interface ForkPushBridgeConfig {
  readonly url: string;
  readonly token: string;
}

const MIN_TOKEN_LENGTH = 32;

/** The bridge from Expo `extra.cxPushBridge`, set by fork.config.ts; null unless it is complete. */
export function parsePushBridgeConfig(extra: unknown): ForkPushBridgeConfig | null {
  const value =
    typeof extra === "object" && extra !== null
      ? (extra as { readonly cxPushBridge?: unknown }).cxPushBridge
      : undefined;
  if (typeof value !== "object" || value === null) return null;
  const { url, token } = value as { readonly url?: unknown; readonly token?: unknown };
  if (typeof url !== "string" || typeof token !== "string") return null;
  if (!url.startsWith("https://") || token.trim().length < MIN_TOKEN_LENGTH) return null;
  return { url: url.replace(/\/+$/, ""), token: token.trim() };
}

const BridgeErrorBody = Schema.Struct({ error: Schema.optional(Schema.String) });

type MobileAction =
  | "register relay mobile device"
  | "unregister relay mobile device"
  | "register relay live activity"
  | "read relay agent activity snapshot";

function requestFailed(action: MobileAction, cause: unknown, status?: number) {
  return new ManagedRelay.ManagedRelayRequestFailedError({
    action,
    transportFailed:
      HttpClientError.isHttpClientError(cause) && cause.reason._tag === "TransportError",
    cause,
    ...(status === undefined ? {} : { status }),
  });
}

function makeBridgeClient(
  base: ManagedRelay.ManagedRelayClient["Service"],
  http: HttpClient.HttpClient,
  config: ForkPushBridgeConfig,
): ManagedRelay.ManagedRelayClient["Service"] {
  const send = (action: MobileAction, request: HttpClientRequest.HttpClientRequest) =>
    http.execute(request.pipe(HttpClientRequest.bearerToken(config.token))).pipe(
      Effect.timeout("15 seconds"),
      Effect.mapError((cause) => requestFailed(action, cause)),
      Effect.filterOrElse(
        (response) => response.status >= 200 && response.status < 300,
        (response) =>
          HttpIncomingMessage.schemaBodyJson(BridgeErrorBody)(response).pipe(
            Effect.orElseSucceed(() => ({ error: undefined })),
            Effect.flatMap((body) =>
              Effect.fail(
                requestFailed(
                  action,
                  body.error === "mobile_device_not_registered"
                    ? new RelayMobileDeviceNotRegisteredError({
                        code: "mobile_device_not_registered",
                        traceId: "cxcode-push-bridge",
                      })
                    : body,
                  response.status,
                ),
              ),
            ),
          ),
      ),
    );
  const ok = { ok: true } as const;

  return {
    ...base,
    relayUrl: config.url,
    registerDevice: ({ payload }) =>
      send(
        "register relay mobile device",
        HttpClientRequest.post(`${config.url}/v1/devices`).pipe(
          HttpClientRequest.bodyJsonUnsafe(payload),
        ),
      ).pipe(Effect.as(ok)),
    unregisterDevice: ({ deviceId }) =>
      send(
        "unregister relay mobile device",
        HttpClientRequest.delete(`${config.url}/v1/devices/${encodeURIComponent(deviceId)}`),
      ).pipe(Effect.as(ok)),
    registerLiveActivity: ({ payload }) =>
      send(
        "register relay live activity",
        HttpClientRequest.post(`${config.url}/v1/live-activities`).pipe(
          HttpClientRequest.bodyJsonUnsafe(payload),
        ),
      ).pipe(Effect.as(ok)),
    getAgentActivitySnapshot: () =>
      send(
        "read relay agent activity snapshot",
        HttpClientRequest.get(`${config.url}/v1/agent-activity`),
      ).pipe(
        Effect.flatMap((response) =>
          HttpIncomingMessage.schemaBodyJson(RelayAgentActivitySnapshotResponse)(response).pipe(
            Effect.mapError((cause) =>
              requestFailed("read relay agent activity snapshot", cause, response.status),
            ),
          ),
        ),
      ),
  };
}

/** Wraps the managed relay layer so its four mobile calls reach the bridge. */
export function withPushBridge<ROut, E, RIn>(
  layer: Layer.Layer<ROut | ManagedRelay.ManagedRelayClient, E, RIn>,
  config: ForkPushBridgeConfig,
): Layer.Layer<ROut | ManagedRelay.ManagedRelayClient, E, RIn | HttpClient.HttpClient> {
  return Layer.effectContext(
    Effect.gen(function* () {
      const context = yield* Effect.context<ROut | ManagedRelay.ManagedRelayClient>();
      const http = yield* HttpClient.HttpClient;
      const base = Context.get(context, ManagedRelay.ManagedRelayClient);
      return Context.add(
        context,
        ManagedRelay.ManagedRelayClient,
        makeBridgeClient(base, http, config),
      );
    }),
  ).pipe(Layer.provide(layer));
}
