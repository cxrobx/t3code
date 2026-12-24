import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { CommandId, MessageId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react-native";
import { useRef } from "react";
import type { WebView } from "react-native-webview";

import * as Dialog from "../components/ui/Dialog";
import { uuidv4 } from "../lib/uuid";
import { enqueueThreadOutboxMessage } from "../state/thread-outbox";
import { MAX_SEND_LENGTH, RESULT_TYPE, readForkSendRequest } from "./htmlRenderSendProtocol";

export { FORK_HTML_RENDER_SEND_SCRIPT } from "./htmlRenderSendProtocol";

// CX fork: an html_render page calls `window.t3.sendMessage(text)` to post text to its thread as
// the user. Nothing is sent until the reader taps Send in a native dialog showing the exact text.
// The official apps lack it, so pages feature-detect it and fall back to copyable text.

function reply(view: WebView<object> | null, id: string, error?: string) {
  const result = { type: RESULT_TYPE, id, ok: error === undefined, error };
  view?.injectJavaScript(`window.postMessage(${JSON.stringify(result)}, "*"); true;`);
}

export interface ForkSendTarget {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}

/**
 * Returns a handler for the WebView's messages: true when it took the message. Without a
 * target (a page opened outside a thread) every request is refused, so the page falls back.
 */
export function useForkHtmlRenderSend(target: ForkSendTarget | null, pageTitle: string) {
  const gt = useGT();
  // One dialog at a time: a page that asks again while one is open is refused.
  const pending = useRef(false);
  return (message: unknown, view: WebView<object> | null): boolean => {
    const request = readForkSendRequest(message);
    if (request === null) return false;
    if (target === null) {
      reply(view, request.id, "Messages are not available here.");
      return true;
    }
    if (request.text.length > MAX_SEND_LENGTH) {
      reply(view, request.id, "The message is too long.");
      return true;
    }
    if (pending.current) {
      reply(view, request.id, "Another message is waiting for confirmation.");
      return true;
    }
    pending.current = true;
    Dialog.alert(
      gt`Send this message from ${{ server: pageTitle }}?`,
      request.text,
      [
        {
          text: gt`Cancel`,
          style: "cancel",
          onPress: () => {
            pending.current = false;
            reply(view, request.id, "Declined.");
          },
        },
        {
          text: gt`Send`,
          onPress: () => {
            pending.current = false;
            enqueueThreadOutboxMessage({
              environmentId: target.environmentId,
              threadId: target.threadId,
              messageId: MessageId.make(uuidv4()),
              commandId: CommandId.make(uuidv4()),
              text: request.text,
              attachments: [],
              dispatchMode: "queue",
              createdAt: new Date().toISOString(),
            }).then(
              () => reply(view, request.id),
              (cause: unknown) => {
                console.error(cause);
                reply(view, request.id, "The message could not be queued.");
              },
            );
          },
        },
      ],
      {
        cancelable: true,
        onDismiss: () => {
          pending.current = false;
          reply(view, request.id, "Declined.");
        },
      },
    );
    return true;
  };
}
