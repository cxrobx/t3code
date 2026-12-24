import { RunId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";

import {
  deriveForkRewindState,
  forkRecalledPromptText,
  forkRewindTargetForMessage,
  forkSupportsConversationRollback,
  type ForkRewindProjection,
} from "./editFromHereModel";

const instanceId = ProviderInstanceId.make("codex");
const run = (ordinal: number) => RunId.make(`run-${ordinal}`);

function projection(statuses: ReadonlyArray<string>): ForkRewindProjection {
  const ordinals = statuses.map((_, index) => index + 1);
  return {
    thread: { activeProviderThreadId: "pt", modelSelection: { instanceId } },
    providerThreads: [{ id: "pt", providerInstanceId: instanceId, providerSessionId: "session" }],
    runs: ordinals.map((ordinal) => ({
      id: run(ordinal),
      ordinal,
      status: statuses[ordinal - 1],
      activeAttemptId: `attempt-${ordinal}`,
    })),
    checkpoints: [
      { runId: null, appRunOrdinal: 0, status: "ready", scopeId: "root" },
      ...ordinals.map((ordinal) => ({
        runId: run(ordinal),
        appRunOrdinal: ordinal,
        status: "ready",
        scopeId: "root",
      })),
    ],
    checkpointScopes: [],
    attempts: ordinals.map((ordinal) => ({ id: `attempt-${ordinal}`, providerTurnId: null })),
    // Run 2 last answered on another provider thread, so the conversation cannot return to it.
    providerTurns: ordinals.map((ordinal) => ({
      id: `turn-${ordinal}`,
      runAttemptId: `attempt-${ordinal}`,
      ordinal: 1,
      providerThreadId: ordinal === 2 ? "other" : "pt",
    })),
    contextHandoffs: [],
  } as unknown as ForkRewindProjection;
}

const userMessage = (ordinal: number) => ({
  role: "user",
  runId: run(ordinal),
  inputIntent: "turn_start" as const,
  visibility: "visible",
});

describe("deriveForkRewindState", () => {
  it("rewinds a message to the end of the run before it, when the provider can return there", () => {
    const state = deriveForkRewindState(
      projection(["completed", "completed", "interrupted"]),
      true,
    );
    expect(state.working).toBe(false);
    expect(forkRewindTargetForMessage(state, userMessage(1))).toBe(0);
    expect(forkRewindTargetForMessage(state, userMessage(2))).toBe(1);
    expect(forkRewindTargetForMessage(state, userMessage(3))).toBeNull();
  });

  it("rewinds past an earlier rewind to the previous live run", () => {
    const state = deriveForkRewindState(
      projection(["completed", "completed", "completed", "rolled_back", "completed"]),
      true,
    );
    expect(forkRewindTargetForMessage(state, userMessage(5))).toBe(3);
    expect(forkRewindTargetForMessage(state, userMessage(4))).toBeNull();
  });

  it("offers nothing on the open run and reports the thread as working", () => {
    const state = deriveForkRewindState(projection(["completed", "running"]), true);
    expect(state.working).toBe(true);
    expect(forkRewindTargetForMessage(state, userMessage(1))).toBe(0);
    expect(forkRewindTargetForMessage(state, userMessage(2))).toBeNull();
  });

  it("offers nothing when the provider cannot roll back", () => {
    const state = deriveForkRewindState(projection(["completed"]), false);
    expect(state.targets.size).toBe(0);
  });

  it("skips steers and inherited history", () => {
    const state = deriveForkRewindState(projection(["completed"]), true);
    expect(forkRewindTargetForMessage(state, { ...userMessage(1), inputIntent: "steer" })).toBe(
      null,
    );
    expect(forkRewindTargetForMessage(state, { ...userMessage(1), visibility: "inherited" })).toBe(
      null,
    );
  });
});

describe("forkSupportsConversationRollback", () => {
  it("follows the provider running the thread", () => {
    const value = projection(["completed"]);
    expect(forkSupportsConversationRollback(value, [{ instanceId }])).toBe(true);
    expect(
      forkSupportsConversationRollback(value, [
        { instanceId, supportsConversationRollback: false },
      ]),
    ).toBe(false);
    expect(forkSupportsConversationRollback(value, [])).toBe(false);
  });
});

describe("forkRecalledPromptText", () => {
  it("drops a generated plan prompt and keeps typed text", () => {
    expect(forkRecalledPromptText("PLEASE IMPLEMENT THIS PLAN:\n# Plan")).toBe("");
    expect(forkRecalledPromptText("fix the bug")).toBe("fix the bug");
  });
});
