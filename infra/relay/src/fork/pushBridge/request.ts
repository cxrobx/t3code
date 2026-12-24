// oxlint-disable effecttsgo/global-fetch -- CX fork host daemon: one read from the local T3 server.
// CX fork: turns the request a thread waits on into an alert that can be answered from the Lock
// Screen. The app answers with its own signed-in session; the bridge only describes the request.
import {
  ORCHESTRATION_PROTOCOL_HEADER,
  ORCHESTRATION_PROTOCOL_VERSION,
} from "@t3tools/contracts/environment";
import { OrchestrationV2ThreadBoundedSnapshot } from "@t3tools/contracts/orchestrationV2";
import {
  approvalTextParts,
  derivePendingThreadRequests,
  type PendingThreadRequests,
} from "@t3tools/client-runtime/state/thread-requests";
import * as Schema from "effect/Schema";

/** The request behind a wait. `threadId` is the subagent's or side chat's when it is theirs. */
export interface WaitRef {
  readonly threadId: string;
  readonly requestId: string;
  /** Secret and link cards, which only the app's own card can answer. */
  readonly userOnly: boolean;
}

export type NotificationAnswer =
  | { readonly kind: "approval"; readonly threadId: string; readonly requestId: string }
  | {
      readonly kind: "question";
      readonly threadId: string;
      readonly requestId: string;
      readonly questionId: string;
      readonly options: ReadonlyArray<string>;
    };

export interface RequestAlert {
  readonly body: string;
  readonly category: string | null;
  readonly answer: NotificationAnswer | null;
}

// Categories are registered by apps/mobile/src/fork/notificationActions.ts; keep the two in step.
export const MAX_OPTION_BUTTONS = 4;
// APNs takes 4 KB. A command that does not fit whole is never approvable from the Lock Screen.
const MAX_DETAIL_BYTES = 1_800;
// A long press has to show the whole command without scrolling.
const MAX_APPROVABLE_BYTES = 600;
const MAX_APPROVABLE_LINES = 10;
const byteLength = (text: string) => new TextEncoder().encode(text).byteLength;

function clip(text: string, bytes: number): string {
  if (byteLength(text) <= bytes) return text;
  let end = Math.min(text.length, bytes);
  while (end > 0 && byteLength(text.slice(0, end)) > bytes - 3) end -= 16;
  return `${text
    .slice(0, Math.max(0, end))
    .replace(/[\uD800-\uDBFF]$/, "")
    .trimEnd()}…`;
}

const open = (body: string): RequestAlert => ({
  body: clip(body, MAX_DETAIL_BYTES),
  category: null,
  answer: null,
});

/** The alert for one pending request, or null when the thread no longer has it. */
export function describeRequest(
  pending: PendingThreadRequests,
  wait: WaitRef,
): RequestAlert | null {
  const approval = pending.approvals.find((request) => request.requestId === wait.requestId);
  if (approval) {
    const detail = approval.detail?.trim() ?? "";
    const reason = approval.reason?.trim();
    const body = [detail || "Approval needed", reason].filter(Boolean).join("\n\n");
    // Approve only what is shown whole: not cut, and with no character a screen would hide.
    const shownWhole =
      detail.length > 0 &&
      byteLength(body) <= MAX_APPROVABLE_BYTES &&
      body.split("\n").length <= MAX_APPROVABLE_LINES &&
      approvalTextParts(body).parts.every((part) => part.named !== true);
    const offers = (decision: "accept" | "decline") =>
      approval.options === undefined ||
      approval.options.some((option) => option.decision === decision);
    const warned = approval.options?.some(
      (option) => option.decision === "accept" && option.warning !== undefined,
    );
    if (
      wait.userOnly ||
      !shownWhole ||
      warned ||
      approval.pushHooks !== undefined ||
      approval.responseCapability !== "live" ||
      !offers("accept") ||
      !offers("decline")
    ) {
      return open(body);
    }
    return {
      body,
      category: "cx_approval",
      answer: { kind: "approval", threadId: wait.threadId, requestId: wait.requestId },
    };
  }

  const input = pending.userInputs.find((request) => request.requestId === wait.requestId);
  if (!input) return null;
  const [question] = input.questions;
  if (!question) return null;
  const more = input.questions.length - 1;
  const lines = [
    question.question,
    ...question.options.map((option, index) => `${index + 1}. ${option.label}`),
    ...(more > 0 ? [`+ ${more} more question${more === 1 ? "" : "s"}`] : []),
  ];
  const body = lines.join("\n");
  const buttons = question.options.length <= MAX_OPTION_BUTTONS ? question.options.length : 0;
  const reply = question.allowCustomAnswer !== false;
  if (
    wait.userOnly ||
    more > 0 ||
    question.multiSelect === true ||
    input.responseCapability === "not_resumable" ||
    byteLength(body) > MAX_DETAIL_BYTES ||
    (buttons === 0 && !reply)
  ) {
    return open(body);
  }
  const options = question.options
    .slice(0, buttons)
    .map((option) => option.value ?? option.label.trim());
  if (byteLength(JSON.stringify(options)) > MAX_DETAIL_BYTES / 2) return open(body);
  return {
    body,
    category: `cx_question_${buttons}${reply ? "_reply" : ""}`,
    answer: {
      kind: "question",
      threadId: wait.threadId,
      requestId: wait.requestId,
      questionId: question.id,
      options,
    },
  };
}

const decodeBounded = Schema.decodeUnknownPromise(
  Schema.toCodecJson(OrchestrationV2ThreadBoundedSnapshot),
);

/** Reads a thread's pending requests over HTTP with the bridge's read-only session. */
export function makeRequestReader(options: { readonly baseUrl: string; readonly token: string }) {
  const base = options.baseUrl.replace(/\/+$/, "");
  return async (wait: WaitRef): Promise<RequestAlert | null> => {
    const response = await fetch(
      `${base}/api/orchestration/threads/${encodeURIComponent(wait.threadId)}/bounded`,
      {
        headers: {
          authorization: `Bearer ${options.token}`,
          [ORCHESTRATION_PROTOCOL_HEADER]: String(ORCHESTRATION_PROTOCOL_VERSION),
        },
        signal: AbortSignal.timeout(5_000),
      },
    );
    if (!response.ok) throw new Error(`thread read answered ${response.status}`);
    const snapshot = await decodeBounded(await response.json());
    return describeRequest(derivePendingThreadRequests(snapshot.projection), wait);
  };
}
