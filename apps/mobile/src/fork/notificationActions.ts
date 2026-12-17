import {
  isAtomCommandOutcomeUnknown,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { CommandId, EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts";
import { requireOptionalNativeModule } from "expo";
import * as Notifications from "expo-notifications";
import { getMessages, msg } from "gt-react-native";
import { AppState, Platform } from "react-native";

import { uuidv4 } from "../lib/uuid";
import { appAtomRegistry } from "../state/atom-registry";
import { threadEnvironment } from "../state/threads";
import { wakeForkConnections } from "./connectionWakeup";
import {
  APPROVAL_CATEGORY,
  APPROVE_ACTION,
  DENY_ACTION,
  MAX_OPTION_BUTTONS,
  REPLY_ACTION,
  optionAction,
  parseNotificationAnswer,
  questionCategory,
  setForkNotificationAnswerHandler,
  type NotificationAnswer,
} from "./notificationAnswer";
import { forkPushBridgeConfig } from "./pushBridge";

const native = requireOptionalNativeModule<{ finishAnswer(id: string): void }>("CXForkNative");

// Shorter than the native side's 25 seconds, so a failure is reported from here with its reason.
const GIVE_UP_AFTER_MS = 20_000;
const ATTEMPT_MS = 7_000;
const RETRY_MS = 600;

async function registerCategories(): Promise<void> {
  const m = await getMessages();
  // The phone must be unlocked to run any of these, so nobody else can answer from the Lock Screen.
  const options = { opensAppToForeground: false, isAuthenticationRequired: true };
  await Notifications.setNotificationCategoryAsync(APPROVAL_CATEGORY, [
    { identifier: APPROVE_ACTION, buttonTitle: m(msg("Approve")), options },
    {
      identifier: DENY_ACTION,
      buttonTitle: m(msg("Deny")),
      options: { ...options, isDestructive: true },
    },
  ]);
  const reply: Notifications.NotificationAction = {
    identifier: REPLY_ACTION,
    buttonTitle: m(msg("Reply")),
    textInput: { submitButtonTitle: m(msg("Send")), placeholder: m(msg("Your answer")) },
    options,
  };
  for (let count = 0; count <= MAX_OPTION_BUTTONS; count += 1) {
    const buttons = Array.from({ length: count }, (_, index) => ({
      identifier: optionAction(index),
      buttonTitle: m(msg`Option ${index + 1}`),
      options,
    }));
    await Notifications.setNotificationCategoryAsync(questionCategory(count, true), [
      ...buttons,
      reply,
    ]);
    if (count > 0) {
      await Notifications.setNotificationCategoryAsync(questionCategory(count, false), buttons);
    }
  }
}

function send(answer: NotificationAnswer, commandId: CommandId, signal: AbortSignal) {
  const environmentId = EnvironmentId.make(answer.environmentId);
  const target = {
    threadId: ThreadId.make(answer.threadId),
    requestId: RuntimeRequestId.make(answer.requestId),
    commandId,
  };
  const options = { reportFailure: false, signal };
  return answer.response.kind === "approval"
    ? runAtomCommand(
        appAtomRegistry,
        threadEnvironment.respondToApproval,
        { environmentId, input: { ...target, decision: answer.response.decision } },
        options,
      )
    : runAtomCommand(
        appAtomRegistry,
        threadEnvironment.respondToUserInput,
        { environmentId, input: { ...target, answers: answer.response.answers } },
        options,
      );
}

/** Sends with one command id until the server takes it or refuses it. Returns the failure, if any. */
async function deliver(answer: NotificationAnswer): Promise<unknown> {
  const commandId = CommandId.make(uuidv4());
  const deadline = Date.now() + GIVE_UP_AFTER_MS;
  if (AppState.currentState !== "active") wakeForkConnections();
  for (;;) {
    const attempt = new AbortController();
    const timer = setTimeout(
      () => attempt.abort(),
      Math.min(ATTEMPT_MS, Math.max(0, deadline - Date.now())),
    );
    const result = await send(answer, commandId, attempt.signal);
    clearTimeout(timer);
    if (result._tag === "Success") return null;
    const failure = squashAtomCommandFailure(result);
    const retryable =
      attempt.signal.aborted ||
      isAtomCommandOutcomeUnknown(result) ||
      (failure as { readonly _tag?: string } | null)?._tag === "EnvironmentRpcUnavailableError";
    if (!retryable || Date.now() + RETRY_MS >= deadline) {
      return failure ?? new Error("unavailable");
    }
    await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
  }
}

async function reportFailure(answer: NotificationAnswer, failure: unknown): Promise<void> {
  console.warn("[cx-fork] notification answer failed", failure);
  const m = await getMessages();
  const reason = failure instanceof Error ? errorDisplayMessage(failure, m) : null;
  await Notifications.scheduleNotificationAsync({
    content: {
      title: m(msg("Your answer was not sent")),
      body: [answer.title, reason ?? m(msg("Open the thread to answer."))]
        .filter(Boolean)
        .join("\n"),
      data: {
        environmentId: answer.environmentId,
        threadId: answer.threadId,
        ...(answer.deepLink === null ? {} : { deepLink: answer.deepLink }),
      },
    },
    trigger: null,
  });
}

/** CX fork: answers from the Lock Screen go out through this app's own signed-in session. */
export function installForkNotificationActions(): () => void {
  if (Platform.OS !== "ios" || forkPushBridgeConfig() === null) return () => {};
  void registerCategories().catch((error: unknown) => {
    console.warn("[cx-fork] notification categories were not registered", error);
  });
  // The launch response arrives both as an event and as the last response.
  const answered = new Set<string>();
  setForkNotificationAnswerHandler((response) => {
    const id = response.notification.request.identifier;
    const answer = parseNotificationAnswer(response);
    if (!answer || answered.has(answer.requestId)) {
      if (!answer) native?.finishAnswer(id);
      return;
    }
    answered.add(answer.requestId);
    void deliver(answer)
      .then(async (failure) => {
        if (failure === null) return;
        // A refused or unsent answer can be given again.
        answered.delete(answer.requestId);
        await reportFailure(answer, failure);
      })
      .catch((error: unknown) => console.warn("[cx-fork] notification answer failed", error))
      .finally(() => native?.finishAnswer(id));
  });
  return () => setForkNotificationAnswerHandler(null);
}
