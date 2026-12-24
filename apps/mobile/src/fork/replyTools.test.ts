import { describe, expect, it } from "vite-plus/test";

import { resolveMarkdownLinkPresentation } from "../lib/markdownLinks";
import { linkTaskNumbers } from "./taskLinks";
import { findVoiceDrafts } from "./voiceDrafts";

describe("links to Chris's other apps", () => {
  it("keeps CXTasks, CXMail and Woodshed links tappable, exactly as written, and no other scheme", () => {
    for (const href of [
      "cxtasks://task/T69",
      "cxmail://message/plan%2B1%40mail.example.org?account=me%40example.com&folder=INBOX&uid=10",
      "cxmail://draft/0278e6ec-4dd4-4661-bd7e-b1cf34edb637",
      "woodshed://piece/prodbylc-sample-these-keys-169",
      "woodshed://lesson/chord-academy-the-experience/lesson-1",
    ]) {
      expect(resolveMarkdownLinkPresentation(href)).toEqual({ kind: "link", href });
    }
    expect(resolveMarkdownLinkPresentation("javascript:alert(1)")).toMatchObject({ href: null });
  });
});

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
