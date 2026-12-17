import * as NodeVM from "node:vm";
import { describe, expect, it } from "vite-plus/test";

import {
  FORK_HTML_RENDER_SEND_SCRIPT,
  MAX_SEND_LENGTH,
  RESULT_TYPE,
  readForkSendRequest,
} from "./htmlRenderSendProtocol";

function page() {
  const posted: string[] = [];
  const listeners: Array<(event: { data: unknown }) => void> = [];
  const window: Record<string, unknown> = {
    ReactNativeWebView: { postMessage: (data: string) => posted.push(data) },
    addEventListener: (type: string, listener: (event: { data: unknown }) => void) => {
      if (type === "message") listeners.push(listener);
    },
  };
  NodeVM.runInNewContext(FORK_HTML_RENDER_SEND_SCRIPT, { window, Promise, Error, JSON });
  const deliver = (data: unknown) => listeners.forEach((listener) => listener({ data }));
  const send = (text: unknown) =>
    (window.t3 as { sendMessage: (text: unknown) => Promise<void> }).sendMessage(text);
  return { posted, deliver, send };
}

describe("html_render send protocol", () => {
  it("posts a ui/message request the app reads back as the same text", () => {
    const { posted, send } = page();
    void send("  Post cost-v2-4  ");
    expect(posted).toHaveLength(1);
    expect(readForkSendRequest(JSON.parse(posted[0]!))).toEqual({
      id: "cx1",
      text: "Post cost-v2-4",
    });
  });

  it("resolves on the app's ok and rejects on its error, matched by id", async () => {
    const { deliver, send } = page();
    const first = send("one");
    const second = send("two");
    deliver({ type: RESULT_TYPE, id: "cx2", ok: false, error: "Declined." });
    deliver({ type: RESULT_TYPE, id: "cx1", ok: true });
    await expect(first).resolves.toBeUndefined();
    await expect(second).rejects.toThrow("Declined.");
  });

  it("ignores results for unknown ids and unrelated messages", async () => {
    const { deliver, send } = page();
    const pending = send("x");
    deliver({ type: RESULT_TYPE, id: "cx9", ok: true });
    deliver({ type: "other", id: "cx1", ok: true });
    deliver(null);
    deliver({ type: RESULT_TYPE, id: "cx1", ok: true });
    await expect(pending).resolves.toBeUndefined();
  });

  it("rejects blank or non-string text without posting", async () => {
    const { posted, send } = page();
    await expect(send("   ")).rejects.toThrow("Nothing to send");
    await expect(send(42)).rejects.toThrow("Nothing to send");
    expect(posted).toHaveLength(0);
  });

  it("does nothing outside the app's WebView", () => {
    const window: Record<string, unknown> = {};
    NodeVM.runInNewContext(FORK_HTML_RENDER_SEND_SCRIPT, { window });
    expect(window.t3).toBeUndefined();
  });

  it("refuses requests that are not plain user text", () => {
    const base = { jsonrpc: "2.0", id: "cx1", method: "ui/message" };
    const text = { type: "text", text: "hi" };
    expect(readForkSendRequest({ ...base, params: { role: "assistant", content: [text] } })).toBe(
      null,
    );
    expect(
      readForkSendRequest({ ...base, params: { role: "user", content: [{ type: "image" }] } }),
    ).toBe(null);
    expect(readForkSendRequest({ ...base, params: { role: "user", content: [] } })).toBe(null);
    expect(readForkSendRequest({ ...base, id: 1, params: { role: "user", content: [text] } })).toBe(
      null,
    );
    expect(readForkSendRequest({ ...base, method: "ui/open-link", params: {} })).toBe(null);
    expect(MAX_SEND_LENGTH).toBeGreaterThan(1000);
  });
});
