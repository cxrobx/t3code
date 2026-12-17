// CX fork: the page side of html_render sends, kept free of React Native so it can be unit tested.
// See htmlRenderSend.ts for how the app handles a request.

const SEND_METHOD = "ui/message";
export const RESULT_TYPE = "cx-html-render-send-result";
export const MAX_SEND_LENGTH = 20_000;

/** Runs before the page's own scripts, so a page can read `window.t3.sendMessage` at load. */
export const FORK_HTML_RENDER_SEND_SCRIPT = `(function(){if(!window.ReactNativeWebView)return;var n=0,p={};window.addEventListener("message",function(e){var d=e.data;if(!d||d.type!==${JSON.stringify(RESULT_TYPE)}||!p[d.id])return;var c=p[d.id];delete p[d.id];d.ok?c[0]():c[1](new Error(d.error||"Not sent"));});var t3=window.t3||{};t3.sendMessage=function(text){return new Promise(function(ok,fail){if(typeof text!=="string"||!text.trim()){fail(new Error("Nothing to send"));return;}var id="cx"+(++n);p[id]=[ok,fail];window.ReactNativeWebView.postMessage(JSON.stringify({jsonrpc:"2.0",id:id,method:${JSON.stringify(SEND_METHOD)},params:{role:"user",content:[{type:"text",text:text}]}}));});};window.t3=t3;})();true;`;

export function readForkSendRequest(
  message: unknown,
): { readonly id: string; readonly text: string } | null {
  if (typeof message !== "object" || message === null) return null;
  const { jsonrpc, id, method, params } = message as Record<string, unknown>;
  if (jsonrpc !== "2.0" || method !== SEND_METHOD || typeof id !== "string") return null;
  if (typeof params !== "object" || params === null) return null;
  const { role, content } = params as Record<string, unknown>;
  if (role !== "user" || !Array.isArray(content)) return null;
  const texts = content.map((block: unknown) =>
    typeof block === "object" &&
    block !== null &&
    (block as Record<string, unknown>).type === "text" &&
    typeof (block as Record<string, unknown>).text === "string"
      ? ((block as Record<string, unknown>).text as string)
      : null,
  );
  if (texts.length === 0 || texts.includes(null)) return null;
  const text = texts.join("\n").trim();
  return text === "" ? null : { id, text };
}
