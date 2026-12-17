import { describe, expect, it } from "vite-plus/test";

import { linkTaskNumbers } from "./taskLinks";
import { findVoiceDrafts } from "./voiceDrafts";

describe("task links", () => {
  it("links task numbers in prose only", () => {
    expect(linkTaskNumbers("Filed as T690, see **T69**.")).toBe(
      "Filed as [T690](cxtasks://task/T690), see **[T69](cxtasks://task/T69)**.",
    );
    const untouched = "T1 gate, `T69`, [T70](https://a.b), /x/T71.md, T72-B, RT80, T12345";
    expect(linkTaskNumbers(untouched)).toBe(untouched);
  });
});

describe("findVoiceDrafts", () => {
  it("finds quoted and plainly fenced messages", () => {
    const markdown = [
      "Here is a text:",
      "",
      "> Hey Sam, are you free on Thursday?",
      "> I can come to you.",
      "",
      "And a DM:",
      "```text",
      "Loved the new record, want to talk shows?",
      "```",
    ].join("\n");
    expect(findVoiceDrafts(markdown)).toEqual([
      "Hey Sam, are you free on Thursday?\nI can come to you.",
      "Loved the new record, want to talk shows?",
    ]);
  });

  it("leaves out code, commands and long text", () => {
    const markdown = [
      "```ts",
      "const hey = you there my friend",
      "```",
      "```",
      "git -C ~/Projects/x push origin main --force-with-lease",
      "```",
      `> ${"word ".repeat(400)}`,
    ].join("\n");
    expect(findVoiceDrafts(markdown)).toEqual([]);
  });
});
