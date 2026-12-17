/**
 * CX fork: reads an answer given with a notification's buttons or reply field. The push bridge
 * (infra/relay/src/fork/pushBridge/request.ts) writes `cxAnswer` and picks the category; keep the
 * two in step.
 */
export const APPROVAL_CATEGORY = "cx_approval";
export const MAX_OPTION_BUTTONS = 4;
export const questionCategory = (options: number, reply: boolean) =>
  `cx_question_${options}${reply ? "_reply" : ""}`;

export const APPROVE_ACTION = "cx_approve";
export const DENY_ACTION = "cx_deny";
export const REPLY_ACTION = "cx_reply";
export const optionAction = (index: number) => `cx_option_${index}`;

export interface NotificationAnswer {
  /** The notification's own id, which the native side tracks the answer by. */
  readonly notificationId: string;
  readonly environmentId: string;
  /** Where the request lives: a subagent's or side chat's thread when it is theirs. */
  readonly threadId: string;
  readonly requestId: string;
  readonly deepLink: string | null;
  readonly title: string;
  readonly response:
    | { readonly kind: "approval"; readonly decision: "accept" | "decline" }
    | { readonly kind: "question"; readonly answers: Readonly<Record<string, string>> };
}

interface ResponseLike {
  readonly actionIdentifier: string;
  readonly userText?: string | undefined;
  readonly notification: {
    readonly request: {
      readonly identifier: string;
      readonly content: { readonly title?: string | null; readonly data?: unknown };
    };
  };
}

const record = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
const text = (value: unknown): string | null =>
  typeof value === "string" && value.length > 0 ? value : null;

function parseResponse(
  answer: Record<string, unknown>,
  action: string,
  userText: string | undefined,
): NotificationAnswer["response"] | null {
  if (answer.kind === "approval") {
    if (action === APPROVE_ACTION) return { kind: "approval", decision: "accept" };
    if (action === DENY_ACTION) return { kind: "approval", decision: "decline" };
    return null;
  }
  const questionId = text(answer.questionId);
  if (answer.kind !== "question" || questionId === null) return null;
  if (action === REPLY_ACTION) {
    const reply = userText?.trim();
    return reply ? { kind: "question", answers: { [questionId]: reply } } : null;
  }
  const options = Array.isArray(answer.options) ? answer.options : [];
  const option = text(options.find((_, index) => optionAction(index) === action));
  return option === null ? null : { kind: "question", answers: { [questionId]: option } };
}

/** The answer in a notification response, or null for a plain tap and for other notifications. */
export function parseNotificationAnswer(response: ResponseLike): NotificationAnswer | null {
  const { request } = response.notification;
  const data = record(request.content.data);
  const answer = record(data?.cxAnswer);
  if (!data || !answer) return null;
  const environmentId = text(data.environmentId);
  const threadId = text(answer.threadId);
  const requestId = text(answer.requestId);
  const parsed = parseResponse(answer, response.actionIdentifier, response.userText);
  if (!environmentId || !threadId || !requestId || !parsed) return null;
  return {
    notificationId: request.identifier,
    environmentId,
    threadId,
    requestId,
    deepLink: text(data.deepLink),
    title: request.content.title ?? "",
    response: parsed,
  };
}

/** True for a response to one of our buttons, which must never open the thread like a tap does. */
export function isAnswerAction(actionIdentifier: string | undefined): boolean {
  return actionIdentifier?.startsWith("cx_") === true;
}

let handler: ((response: ResponseLike) => void) | null = null;

export function setForkNotificationAnswerHandler(next: typeof handler): void {
  handler = next;
}

/** Hook in notificationNavigation.ts: takes button and reply responses away from tap handling. */
export function interceptForkNotificationResponse(response: ResponseLike): boolean {
  if (!isAnswerAction(response.actionIdentifier)) return false;
  handler?.(response);
  return true;
}
