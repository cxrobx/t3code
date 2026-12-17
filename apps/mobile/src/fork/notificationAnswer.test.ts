import { describe, expect, it } from "vite-plus/test";

import {
  APPROVE_ACTION,
  DENY_ACTION,
  interceptForkNotificationResponse,
  optionAction,
  parseNotificationAnswer,
  REPLY_ACTION,
} from "./notificationAnswer";

const DEFAULT_TAP = "expo.modules.notifications.actions.DEFAULT";
const respond = (actionIdentifier: string, cxAnswer: unknown, userText?: string) => ({
  actionIdentifier,
  userText,
  notification: {
    request: {
      identifier: "push-1",
      content: {
        title: "Fix the build",
        data: {
          environmentId: "env",
          threadId: "parent",
          deepLink: "/threads/env/parent",
          cxAnswer,
        },
      },
    },
  },
});
const approval = { kind: "approval", threadId: "child", requestId: "request" };
const question = {
  kind: "question",
  threadId: "parent",
  requestId: "request",
  questionId: "q",
  options: ["first", "second"],
};

describe("notification answers", () => {
  it("answers the request's own thread with the pressed decision", () => {
    expect(parseNotificationAnswer(respond(APPROVE_ACTION, approval))).toMatchObject({
      threadId: "child",
      response: { kind: "approval", decision: "accept" },
    });
    expect(parseNotificationAnswer(respond(DENY_ACTION, approval))?.response).toEqual({
      kind: "approval",
      decision: "decline",
    });
  });

  it("maps option buttons and replies to the question", () => {
    expect(parseNotificationAnswer(respond(optionAction(1), question))?.response).toEqual({
      kind: "question",
      answers: { q: "second" },
    });
    expect(parseNotificationAnswer(respond(REPLY_ACTION, question, " neither "))?.response).toEqual(
      {
        kind: "question",
        answers: { q: "neither" },
      },
    );
  });

  it("never turns a tap, an empty reply or a mismatched button into an answer", () => {
    expect(parseNotificationAnswer(respond(DEFAULT_TAP, approval))).toBeNull();
    expect(parseNotificationAnswer(respond(REPLY_ACTION, question, "  "))).toBeNull();
    expect(parseNotificationAnswer(respond(optionAction(2), question))).toBeNull();
    expect(parseNotificationAnswer(respond(APPROVE_ACTION, question))).toBeNull();
    expect(parseNotificationAnswer(respond(optionAction(0), approval))).toBeNull();
    expect(interceptForkNotificationResponse(respond(DEFAULT_TAP, approval))).toBe(false);
  });
});
