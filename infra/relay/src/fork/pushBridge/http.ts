// oxlint-disable effecttsgo/node-builtin-import -- CX fork host daemon: a small JSON API on loopback.
// CX fork: the four relay calls CX Code makes for notifications, and /v1/notify for services on the
// mini, behind one bearer token.
// Bodies use the relay's own request schemas from @t3tools/contracts/relay.
import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";

import {
  RelayDeviceRegistrationRequest,
  RelayLiveActivityRegistrationRequest,
} from "@t3tools/contracts/relay";
import * as Schema from "effect/Schema";

import { DeviceNotRegistered, type Bridge, type BridgeLog } from "./bridge.ts";

const isDeviceNotRegistered = Schema.is(DeviceNotRegistered);

/** POST /v1/notify: an alert about one thread, from a service on the mini (T3 Inbox). */
const NotifyRequest = Schema.Struct({
  title: Schema.NonEmptyString,
  body: Schema.String,
  environmentId: Schema.String,
  threadId: Schema.String,
});
const decodeNotify = Schema.decodeUnknownSync(NotifyRequest);

const MAX_BODY_BYTES = 64 * 1024;
const decodeDevice = Schema.decodeUnknownSync(RelayDeviceRegistrationRequest);
const decodeLiveActivity = Schema.decodeUnknownSync(RelayLiveActivityRegistrationRequest);

const digest = (value: string) => NodeCrypto.createHash("sha256").update(value).digest();

/** Constant-time bearer check; hashing first evens out the lengths timingSafeEqual needs. */
export function makeBearerCheck(token: string): (header: string | undefined) => boolean {
  if (token.trim().length < 32) throw new Error("the bridge token must be at least 32 characters");
  const expected = digest(token.trim());
  return (header) => {
    const match = /^Bearer (.+)$/.exec(header ?? "");
    return match !== null && NodeCrypto.timingSafeEqual(digest(match[1]!.trim()), expected);
  };
}

function send(response: NodeHttp.ServerResponse, status: number, body: unknown): void {
  const json = JSON.stringify(body);
  response.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(json),
    "cache-control": "no-store",
  });
  response.end(json);
}

function readBody(request: NodeHttp.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new RangeError("body too large"));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch (error) {
        reject(error);
      }
    });
    request.on("error", reject);
  });
}

export function makeHttpHandler(options: {
  readonly bridge: Bridge;
  readonly token: string;
  readonly log: BridgeLog;
  readonly health: () => Record<string, unknown>;
}): NodeHttp.RequestListener {
  const authorized = makeBearerCheck(options.token);
  return (request, response) => {
    void (async () => {
      const url = new URL(request.url ?? "/", "http://bridge.invalid");
      const route = `${request.method} ${url.pathname}`;
      if (route === "GET /healthz") {
        send(response, 200, { ok: true, ...options.health() });
        return;
      }
      if (!authorized(request.headers.authorization)) {
        send(response, 401, { error: "unauthorized" });
        return;
      }
      try {
        if (route === "POST /v1/devices") {
          await options.bridge.registerDevice(decodeDevice(await readBody(request)));
          send(response, 200, { ok: true });
          return;
        }
        if (route === "POST /v1/live-activities") {
          await options.bridge.registerLiveActivity(decodeLiveActivity(await readBody(request)));
          send(response, 200, { ok: true });
          return;
        }
        if (route === "POST /v1/notify") {
          const sent = await options.bridge.notify(decodeNotify(await readBody(request)));
          send(response, 200, { ok: true, sent });
          return;
        }
        if (route === "GET /v1/agent-activity") {
          send(response, 200, options.bridge.snapshot());
          return;
        }
        const device = /^DELETE \/v1\/devices\/([^/]+)$/.exec(route);
        if (device) {
          await options.bridge.unregisterDevice(decodeURIComponent(device[1]!));
          send(response, 200, { ok: true });
          return;
        }
        send(response, 404, { error: "not_found" });
      } catch (error) {
        if (isDeviceNotRegistered(error)) {
          send(response, 404, { error: "mobile_device_not_registered" });
          return;
        }
        if (
          error instanceof RangeError ||
          error instanceof SyntaxError ||
          Schema.isSchemaError(error)
        ) {
          send(response, 400, { error: "invalid_request" });
          return;
        }
        options.log.warn("request failed", {
          route,
          error: error instanceof Error ? error.message : String(error),
        });
        send(response, 500, { error: "internal_error" });
      }
    })();
  };
}
