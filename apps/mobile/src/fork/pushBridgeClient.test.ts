import { assert, describe, it } from "@effect/vitest";
import { ManagedRelay } from "@t3tools/client-runtime/relay";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import { parsePushBridgeConfig, withPushBridge } from "./pushBridgeClient";

const preferences = {
  notificationsEnabled: true,
  liveActivitiesEnabled: true,
  notifyOnApproval: true,
  notifyOnInput: true,
  notifyOnCompletion: true,
  notifyOnFailure: true,
};

const bridge = { url: "https://bridge.test/", token: "b".repeat(40) };

describe("fork push bridge", () => {
  it("reads the bridge only from a complete https config", () => {
    assert.deepStrictEqual(parsePushBridgeConfig({ cxPushBridge: bridge }), {
      url: "https://bridge.test",
      token: "b".repeat(40),
    });
    assert.isNull(parsePushBridgeConfig({ cxPushBridge: null }));
    assert.isNull(parsePushBridgeConfig({ cxPushBridge: {} }));
    assert.isNull(
      parsePushBridgeConfig({ cxPushBridge: { url: "http://bridge.test", token: "b".repeat(40) } }),
    );
    assert.isNull(
      parsePushBridgeConfig({ cxPushBridge: { url: "https://bridge.test", token: "short" } }),
    );
  });

  it.effect("sends the mobile relay calls to the bridge with its token", () =>
    Effect.gen(function* () {
      const requests: Array<{ method: string; url: string; authorization: string | undefined }> =
        [];
      const http = HttpClient.make((request) => {
        requests.push({
          method: request.method,
          url: request.url,
          authorization: request.headers.authorization,
        });
        const path = new URL(request.url).pathname;
        const response =
          path === "/v1/live-activities"
            ? Response.json({ error: "mobile_device_not_registered" }, { status: 404 })
            : path === "/v1/agent-activity"
              ? Response.json({ aggregate: null })
              : Response.json({ ok: true });
        return Effect.succeed(HttpClientResponse.fromWeb(request, response));
      });
      const base = Layer.succeed(ManagedRelay.ManagedRelayClient, {
        relayUrl: "http://relay.invalid",
      } as unknown as ManagedRelay.ManagedRelayClient["Service"]);
      const layer = withPushBridge(base, {
        url: "https://bridge.test",
        token: "b".repeat(40),
      }).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, http)));

      const result = yield* Effect.gen(function* () {
        const client = yield* ManagedRelay.ManagedRelayClient;
        yield* client.registerDevice({
          clerkToken: "ignored",
          payload: {
            deviceId: "duo",
            label: "iPhone Duo",
            platform: "ios",
            iosMajorVersion: 26,
            pushToken: "a".repeat(64),
            preferences,
          },
        });
        const snapshot = yield* client.getAgentActivitySnapshot({ clerkToken: "ignored" });
        yield* client.unregisterDevice({ clerkToken: "ignored", deviceId: "duo/1" });
        const missing = yield* client
          .registerLiveActivity({
            clerkToken: "ignored",
            payload: { deviceId: "duo", activityPushToken: "c".repeat(64) },
          })
          .pipe(Effect.flip);
        return { relayUrl: client.relayUrl, snapshot, missing };
      }).pipe(Effect.provide(layer));

      assert.strictEqual(result.relayUrl, "https://bridge.test");
      assert.deepStrictEqual(result.snapshot, { aggregate: null });
      // remoteRegistration re-registers the device when a Live Activity reports it missing.
      assert.isTrue(ManagedRelay.isDeviceNotRegisteredError(result.missing));
      assert.deepStrictEqual(
        requests.map((r) => `${r.method} ${r.url}`),
        [
          "POST https://bridge.test/v1/devices",
          "GET https://bridge.test/v1/agent-activity",
          "DELETE https://bridge.test/v1/devices/duo%2F1",
          "POST https://bridge.test/v1/live-activities",
        ],
      );
      for (const request of requests) {
        assert.strictEqual(request.authorization, `Bearer ${"b".repeat(40)}`);
      }
    }),
  );
});
