import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";

import { CONFIRM_DELAY_MS, Publisher, type ShellView } from "./activity.ts";
import { attentionAggregate, unreadThreadIds } from "./attention.ts";

const environmentId = EnvironmentId.make("env-1");
const projectId = ProjectId.make("project-1");
const START = Date.parse("2026-12-16T12:00:00.000Z");
const at = (ms: number) => DateTime.makeUnsafe(ms);
const parentId = ThreadId.make("parent");

function thread(
  id: string,
  overrides: Partial<Record<keyof OrchestrationV2ThreadShell, unknown>> = {},
): OrchestrationV2ThreadShell {
  return {
    id: ThreadId.make(id),
    projectId,
    title: `Thread ${id}`,
    modelSelection: { instanceId: "codex", model: "gpt-5" },
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: ThreadId.make(id) },
    status: "completed",
    activityRunStatus: null,
    pendingRuntimeRequest: null,
    pendingBackgroundTasks: [],
    settledOverride: null,
    archivedAt: null,
    latestRunId: `run-${id}`,
    latestRunCompletedAt: at(START - 60_000),
    lastVisitedAt: at(START - 30_000),
    updatedAt: at(START - 60_000),
    ...overrides,
  } as unknown as OrchestrationV2ThreadShell;
}

const sideChat = (overrides: Partial<Record<keyof OrchestrationV2ThreadShell, unknown>>) =>
  thread("side", {
    lineage: {
      parentThreadId: parentId,
      relationshipToParent: "fork",
      rootThreadId: parentId,
      sideChat: true,
    },
    lastVisitedAt: null,
    ...overrides,
  });

const view = (...threads: OrchestrationV2ThreadShell[]): ShellView => ({
  environmentId,
  threads,
  projects: [{ id: projectId, title: "Project" }],
});

describe("side chat results on the push bridge", () => {
  it("announces a side chat's result on its settled parent, unread until opened", () => {
    const publisher = new Publisher(START);
    const parent = thread("parent", { settledOverride: "settled" });
    const running = sideChat({
      status: "running",
      activityRunStatus: "running",
      latestRunCompletedAt: null,
    });
    expect(publisher.pass(view(parent, running), START + 1_000)).toEqual([]);

    const done = sideChat({
      latestRunCompletedAt: at(START + 4_000),
      updatedAt: at(START + 4_000),
    });
    publisher.pass(view(parent, done), START + 4_000);
    const published = publisher.pass(view(parent, done), START + 4_000 + CONFIRM_DELAY_MS);
    expect(published).toHaveLength(1);
    expect(published[0]?.state).toMatchObject({
      threadId: parentId,
      threadTitle: "Thread parent",
      phase: "completed",
      detail: "A side chat finished.",
      deepLink: "/threads/env-1/parent",
    });

    const unread = unreadThreadIds(view(parent, done), START + 10_000);
    expect(unread.has(parentId)).toBe(true);
    expect(attentionAggregate([published[0]!.state!], unread, START + 10_000)).not.toBeNull();

    const opened = sideChat({
      latestRunCompletedAt: at(START + 4_000),
      lastVisitedAt: at(START + 8_000),
    });
    expect(unreadThreadIds(view(parent, opened), START + 10_000).has(parentId)).toBe(false);
  });

  it("keeps the parent's own work ahead of a side chat result", () => {
    const publisher = new Publisher(START);
    const parent = thread("parent", {
      status: "running",
      activityRunStatus: "running",
      latestRunCompletedAt: null,
    });
    const done = sideChat({ latestRunCompletedAt: at(START + 500) });
    const published = publisher.pass(view(parent, done), START + 1_000);
    expect(published.map((p) => p.state?.phase)).toEqual(["running"]);
  });
});
