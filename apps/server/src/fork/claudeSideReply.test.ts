import { MessageId, ScheduledTaskId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ChatImageAttachment } from "@t3tools/contracts/chatAttachment";
import * as Schema from "effect/Schema";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { describe, expect, it } from "vite-plus/test";

import { claudeSideReplyQuestion } from "./claudeSideReply.ts";

const image = Schema.decodeSync(ChatImageAttachment)({
  type: "image",
  id: "attachment-1",
  name: "a.png",
  mimeType: "image/png",
  sizeBytes: 1,
});

const typed = (
  text: string,
  overrides: Partial<ProviderAdapter.ProviderAdapterTurnMessage> = {},
): ProviderAdapter.ProviderAdapterTurnMessage => ({
  messageId: MessageId.make("message-1"),
  text,
  attachments: [],
  createdBy: "user",
  creationSource: "web",
  ...overrides,
});

describe("claudeSideReplyQuestion", () => {
  it("asks only about messages the user typed", () => {
    expect(claudeSideReplyQuestion(typed("how's it going?"))).toContain("how's it going?");
    expect(claudeSideReplyQuestion(typed("ok", { creationSource: "mobile" }))).toBeDefined();
    for (const notTyped of [
      typed("Task finished.", { createdBy: "system", creationSource: "server" }),
      typed("Daily check", { scheduledTaskId: ScheduledTaskId.make("task-1") }),
      typed("From another thread", { senderThreadId: ThreadId.make("thread-2") }),
      typed("Via MCP", { creationSource: "mcp" }),
    ]) {
      expect(claudeSideReplyQuestion(notTyped)).toBeUndefined();
    }
  });

  it("skips what it would answer blind or what runs as its own turn", () => {
    expect(
      claudeSideReplyQuestion(typed("what's in this?", { attachments: [image] })),
    ).toBeUndefined();
    expect(claudeSideReplyQuestion(typed("   "))).toBeUndefined();
    expect(claudeSideReplyQuestion(typed("/compact"))).toBeUndefined();
    expect(claudeSideReplyQuestion(typed("/review the diff"))).toBeUndefined();
    expect(claudeSideReplyQuestion(typed("/Users/cx/app.ts looks wrong"))).toBeDefined();
  });
});
