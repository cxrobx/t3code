import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Predicate from "effect/Predicate";

// CX fork: a message sent while Claude works gets a quick reply from Claude Code's side question
// (its /btw), answered from the live session, while the same message still steers the turn.

/** Names the reply's turn item after the steer's message, so moving one can move the other. */
export function claudeSideReplyNativeItemId(messageId: string): string {
  return `cx-side-reply:${messageId}`;
}

/** The side question for a steer, or undefined when it gets no quick reply. */
export function claudeSideReplyQuestion(
  message: ProviderAdapter.ProviderAdapterV2TurnMessage,
): string | undefined {
  // Only what the user typed: notices, scheduled tasks and other threads' messages also steer.
  if (
    message.createdBy !== "user" ||
    (message.creationSource !== "web" && message.creationSource !== "mobile") ||
    message.scheduledTaskId !== undefined ||
    message.senderThreadId !== undefined ||
    // The side question cannot see attachments, so it would answer blind.
    message.attachments.length > 0
  ) {
    return undefined;
  }
  const text = message.text.trim();
  // A slash command runs as a turn of its own; a leading path (a second slash) is plain text.
  if (text.length === 0 || /^\/[^\s/]*(?:\s|$)/u.test(text)) return undefined;
  return [
    "The user sent the message below while you were working.",
    "It has also been passed to the running task.",
    "Reply in one or two short sentences: answer it if it is a question, or acknowledge it if it is a request.",
    "Never say you cannot act on it from here.",
    "",
    text,
  ].join("\n");
}

/**
 * askSideQuestion exists at runtime but is missing from the SDK's Query type. Returns null when
 * this SDK lacks it or Claude gave no real answer.
 */
export async function askClaudeSideQuestion(
  queryRuntime: object,
  question: string,
  signal: AbortSignal,
): Promise<string | null> {
  const ask: unknown = Reflect.get(queryRuntime, "askSideQuestion");
  if (typeof ask !== "function") return null;
  const reply: unknown = await Reflect.apply(ask, queryRuntime, [question, { signal }]);
  if (!Predicate.isObject(reply) || reply.synthetic === true) return null;
  const text = typeof reply.response === "string" ? reply.response.trim() : "";
  return text.length > 0 ? text : null;
}
