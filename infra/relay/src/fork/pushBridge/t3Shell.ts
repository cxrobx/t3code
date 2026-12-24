// CX fork: follows the local T3 server's thread shell as an ordinary read-only client, the
// way the apps do, so the official server needs nothing but a scoped session for the bridge.
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  ORCHESTRATION_PROTOCOL_HEADER,
  ORCHESTRATION_PROTOCOL_VERSION,
} from "@t3tools/contracts/environment";
import type { OrchestrationV2ShellSnapshot } from "@t3tools/contracts/orchestrationV2";
import { WsRpcGroup } from "@t3tools/contracts/rpc";
import { applyShellStreamEventsWithStatus } from "@t3tools/client-runtime/state/shell";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Socket from "effect/socket/Socket";

import type { ShellView } from "./activity.ts";
import type { BridgeLog } from "./bridge.ts";

const EnvironmentDescriptor = Schema.Struct({
  environmentId: EnvironmentId,
  orchestrationProtocolVersion: Schema.optional(Schema.Number),
});
const Ticket = Schema.Struct({ ticket: Schema.String });

class ShellResync extends Schema.TaggedError<ShellResync>()("ShellResync", {}) {}
class ShellConnectFailed extends Schema.TaggedError<ShellConnectFailed>()("ShellConnectFailed", {
  step: Schema.String,
  cause: Schema.Defect(),
}) {}

const fetchJson = <S extends Schema.Top>(
  step: string,
  schema: S,
  request: HttpClientRequest.HttpClientRequest,
) =>
  HttpClient.execute(request).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap(HttpIncomingMessage.schemaBodyJson(schema)),
    Effect.timeout("10 seconds"),
    Effect.mapError((cause) => new ShellConnectFailed({ step, cause })),
  );

export interface ShellSourceStatus {
  readonly connected: boolean;
  readonly environmentId: string | null;
}

/**
 * Streams the shell and calls `onView` after every applied change. Reconnects with backoff and
 * starts over from a full snapshot whenever the stream cannot be resumed.
 */
export function startShellSource(options: {
  readonly baseUrl: string;
  readonly token: string;
  readonly log: BridgeLog;
  readonly onView: (view: ShellView) => void;
}): { readonly status: () => ShellSourceStatus; readonly stop: () => Promise<void> } {
  const base = options.baseUrl.replace(/\/+$/, "");
  const authHeaders = {
    authorization: `Bearer ${options.token}`,
    [ORCHESTRATION_PROTOCOL_HEADER]: String(ORCHESTRATION_PROTOCOL_VERSION),
  };
  let status: ShellSourceStatus = { connected: false, environmentId: null };

  const connectOnce = Effect.gen(function* () {
    const descriptor = yield* fetchJson(
      "environment descriptor",
      EnvironmentDescriptor,
      HttpClientRequest.get(`${base}/.well-known/t3/environment`),
    );
    if (
      descriptor.orchestrationProtocolVersion !== undefined &&
      descriptor.orchestrationProtocolVersion !== ORCHESTRATION_PROTOCOL_VERSION
    ) {
      options.log.warn(
        "T3 server speaks another orchestration protocol; rebuild the bridge from a matching checkout",
        {
          server: descriptor.orchestrationProtocolVersion,
          bridge: ORCHESTRATION_PROTOCOL_VERSION,
        },
      );
    }
    const { ticket } = yield* fetchJson(
      "websocket ticket",
      Ticket,
      HttpClientRequest.post(`${base}/api/auth/websocket-ticket`).pipe(
        HttpClientRequest.setHeaders(authHeaders),
      ),
    );
    const wsUrl = `${base.replace(/^http/, "ws")}/ws?orchestrationProtocol=${ORCHESTRATION_PROTOCOL_VERSION}&wsTicket=${encodeURIComponent(ticket)}`;
    const protocol = RpcClient.layerProtocolSocket().pipe(
      Layer.provide(
        Socket.layerWebSocket(wsUrl).pipe(Layer.provide(Socket.layerWebSocketConstructorGlobal)),
      ),
      Layer.provide(RpcSerialization.layerJson),
    );
    yield* Effect.gen(function* () {
      const client = yield* RpcClient.make(WsRpcGroup);
      let snapshot: OrchestrationV2ShellSnapshot | null = null;
      const emit = (next: OrchestrationV2ShellSnapshot) => {
        snapshot = next;
        options.onView({
          environmentId: descriptor.environmentId,
          threads: next.threads,
          projects: next.projects,
        });
      };
      yield* client["orchestration.subscribeShell"]({}).pipe(
        Stream.runForEach((item) =>
          Effect.suspend(() => {
            switch (item.kind) {
              case "snapshot":
                if (!status.connected) {
                  options.log.info("following the T3 server shell", {
                    environmentId: descriptor.environmentId,
                    threads: item.snapshot.threads.length,
                  });
                }
                status = { connected: true, environmentId: descriptor.environmentId };
                emit(item.snapshot);
                return Effect.void;
              case "synchronized":
              case "snapshot-required":
                return item.kind === "snapshot-required"
                  ? Effect.fail(new ShellResync())
                  : Effect.void;
              default: {
                if (snapshot === null) return Effect.void;
                const applied = applyShellStreamEventsWithStatus(snapshot, [item]);
                if (applied.missingPatchTarget) return Effect.fail(new ShellResync());
                if (applied.snapshot !== snapshot) emit(applied.snapshot);
                return Effect.void;
              }
            }
          }),
        ),
      );
    }).pipe(Effect.scoped, Effect.provide(protocol));
  });

  const loop = Effect.gen(function* () {
    let delayMs = 1_000;
    while (true) {
      const startedAt = yield* Clock.currentTimeMillis;
      const exit = yield* Effect.exit(connectOnce);
      status = { connected: false, environmentId: status.environmentId };
      // A connection that stayed up resets the backoff.
      if ((yield* Clock.currentTimeMillis) - startedAt > 60_000) delayMs = 1_000;
      options.log.warn("T3 shell stream ended; reconnecting", {
        inMs: delayMs,
        reason: exit._tag === "Failure" ? String(exit.cause).slice(0, 300) : "stream completed",
      });
      yield* Effect.sleep(delayMs);
      delayMs = Math.min(delayMs * 2, 30_000);
    }
  });

  const fiber = Effect.runFork(loop.pipe(Effect.provide(FetchHttpClient.layer)));
  return {
    status: () => status,
    stop: () => Effect.runPromise(Fiber.interrupt(fiber)).then(() => undefined),
  };
}
