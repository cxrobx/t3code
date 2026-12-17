// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers, effecttsgo/global-date, effecttsgo/global-console -- CX fork host daemon entry point, run by a LaunchAgent.
// CX fork: CX Code's push sender on the Mac mini. Follows the local T3 server as a read-only
// client, decides what the relay would deliver, and sends it to APNs with the fork's key.
// Run through fork/push-bridge/run.sh, which supplies the secrets from the Keychain.
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as Redacted from "effect/Redacted";

import { HEARTBEAT_INTERVAL_MS, Publisher, type ShellView } from "./activity.ts";
import { makeApnsSender } from "./apns.ts";
import { Bridge, type BridgeLog } from "./bridge.ts";
import { unreadThreadIds } from "./attention.ts";
import { makeHttpHandler } from "./http.ts";
import { makeRequestReader } from "./request.ts";
import { startShellSource } from "./t3Shell.ts";

const PASS_DEBOUNCE_MS = 300;
const SWEEP_INTERVAL_MS = 60_000;

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

/** The Keychain holds the .p8 base64-encoded; a PEM is accepted as is. */
export function decodeApnsKey(raw: string): string {
  const trimmed = raw.trim();
  return trimmed.startsWith("-----BEGIN")
    ? trimmed
    : Buffer.from(trimmed, "base64").toString("utf8");
}

const log: BridgeLog = {
  info: (message, fields) =>
    console.log(
      JSON.stringify({ at: new Date().toISOString(), level: "info", message, ...fields }),
    ),
  warn: (message, fields) =>
    console.warn(
      JSON.stringify({ at: new Date().toISOString(), level: "warn", message, ...fields }),
    ),
};

function main() {
  const environment = process.env.CXCODE_APNS_ENVIRONMENT?.trim() || "sandbox";
  if (environment !== "sandbox" && environment !== "production") {
    throw new Error("CXCODE_APNS_ENVIRONMENT must be sandbox or production");
  }
  const port = Number(process.env.CXCODE_PUSH_PORT ?? 8797);
  const stateFile =
    process.env.CXCODE_PUSH_STATE_FILE?.trim() ||
    NodePath.join(NodeOS.homedir(), "Library", "Application Support", "cxcode-push", "state.json");

  const apns = makeApnsSender({
    teamId: process.env.CXCODE_APNS_TEAM_ID?.trim() || "CCYV5HQZCM",
    keyId: required("CXCODE_APNS_KEY_ID"),
    privateKey: Redacted.make(decodeApnsKey(required("CXCODE_APNS_KEY"))),
    bundleId: process.env.CXCODE_APNS_BUNDLE_ID?.trim() || "app.cxcode",
    environment,
    originOverride: process.env.CXCODE_APNS_ORIGIN?.trim() || undefined,
  });
  const t3 = {
    baseUrl: process.env.CXCODE_T3_URL?.trim() || "http://127.0.0.1:3773",
    token: required("CXCODE_T3_READ_TOKEN"),
  };
  const bridge = new Bridge({
    stateFile,
    apns,
    log,
    now: Date.now,
    readRequest: makeRequestReader(t3),
  });
  const publisher = new Publisher(
    Date.now(),
    bridge.restoredPublisher(),
    bridge.workingThreadIds(),
  );

  let view: ShellView | null = null;
  let passTimer: ReturnType<typeof setTimeout> | null = null;
  let deadlineTimer: ReturnType<typeof setTimeout> | null = null;
  const runPass = () => {
    passTimer = null;
    if (view === null) return;
    const publications = publisher.pass(view, Date.now());
    const unread = unreadThreadIds(view, Date.now());
    void bridge.publish(publications, publisher.snapshot(), unread).catch((error: unknown) => {
      log.warn("publish failed", { error: error instanceof Error ? error.message : String(error) });
    });
    const deadline = publisher.nextDeadline();
    if (deadlineTimer) clearTimeout(deadlineTimer);
    deadlineTimer =
      deadline === null ? null : setTimeout(schedulePass, Math.max(0, deadline - Date.now()) + 10);
  };
  const schedulePass = () => {
    passTimer ??= setTimeout(runPass, PASS_DEBOUNCE_MS);
  };

  const shell = startShellSource({
    ...t3,
    log,
    onView: (next) => {
      view = next;
      schedulePass();
    },
  });
  const heartbeat = setInterval(() => {
    publisher.markHeartbeat();
    schedulePass();
  }, HEARTBEAT_INTERVAL_MS);
  const sweep = setInterval(() => void bridge.sweep(), SWEEP_INTERVAL_MS);

  const server = NodeHttp.createServer(
    makeHttpHandler({
      bridge,
      token: required("CXCODE_PUSH_BRIDGE_TOKEN"),
      log,
      health: () => ({
        t3: shell.status(),
        devices: bridge.deviceCount(),
        apnsEnvironment: environment,
      }),
    }),
  );
  server.listen(port, "127.0.0.1", () => {
    log.info("push bridge listening", { port, apnsEnvironment: environment, stateFile });
  });

  const stop = () => {
    clearInterval(heartbeat);
    clearInterval(sweep);
    if (passTimer) clearTimeout(passTimer);
    if (deadlineTimer) clearTimeout(deadlineTimer);
    server.close();
    void Promise.allSettled([shell.stop(), apns.close()]).then(() => process.exit(0));
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}

if (import.meta.main) main();
