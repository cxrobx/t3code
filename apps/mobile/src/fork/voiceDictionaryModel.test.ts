import { SpeechCustomWords } from "@t3tools/contracts/speech";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  VOICEINK_DEFAULT_DICTIONARY,
  addReplacementRule,
  addVocabularyWords,
  applyForkVoiceDictionaryToText,
  parseDictionaryList,
  removeReplacementRule,
  removeReplacementTrigger,
  removeVocabularyWord,
  sanitizeForkVoiceDictionary,
  toSpeechCustomWords,
  updateReplacementRule,
} from "./voiceDictionaryModel";

const isSpeechCustomWords = Schema.is(SpeechCustomWords);

describe("voiceDictionaryModel", () => {
  it("ships with the VoiceInk dictionary entries", () => {
    expect(VOICEINK_DEFAULT_DICTIONARY.replacements).toHaveLength(16);
    expect(VOICEINK_DEFAULT_DICTIONARY.vocabulary).toHaveLength(9);
    expect(isSpeechCustomWords(toSpeechCustomWords(VOICEINK_DEFAULT_DICTIONARY))).toBe(true);
  });

  it("applies VoiceInk word replacements boundary-aware and case-insensitively", () => {
    const apply = (text: string) =>
      applyForkVoiceDictionaryToText(text, VOICEINK_DEFAULT_DICTIONARY);

    expect(apply("Check CXML and CX tasks in cloud MD")).toBe(
      "Check CXMail and CXTasks in CLAUDE.md",
    );
    expect(apply("Open clog code or clawed code with Cloud Desktop")).toBe(
      "Open Claude Code or Claude Code with Claude Desktop",
    );
    expect(apply("Use M C P and Zer MCP with play right in Ghosty")).toBe(
      "Use MCP and Zen MCP with Playwright in Ghostty",
    );
    expect(apply("Spawn a sub-Asian to talk to Anthropoc on CloudFair")).toBe(
      "Spawn a sub-agent to talk to Anthropic on Cloudflare",
    );
    expect(apply("Compare voice ink with Whisperflow and codecs")).toBe(
      "Compare VoiceInk with Wispr Flow and codex",
    );
    // Does not clobber substrings inside larger words.
    expect(apply("unclodded playwrights")).toBe("unclodded playwrights");
    // Punctuation counts as a boundary.
    expect(apply("(clod), CXML!")).toBe("(claude), CXMail!");
  });

  it("applies fuzzy and phonetic vocabulary matching without overwriting explicit replacements", () => {
    const apply = (text: string) =>
      applyForkVoiceDictionaryToText(text, VOICEINK_DEFAULT_DICTIONARY);

    expect(apply("Check madkraft and herder and mithos")).toBe(
      "Check Madcraft and herdr and mythos",
    );
    // Preserves explicit CX Mail vs CXMail distinction.
    expect(apply("Open CX Mail and cxmail")).toBe("Open CX Mail and CXMail");
    // Explicit replacement CLAUDE.md is not reverted to vocabulary claude.md.
    expect(apply("Edit cloth MD now")).toBe("Edit CLAUDE.md now");
  });

  it("parses comma and newline lists and prevents duplicate triggers", () => {
    expect(parseDictionaryList("foo, Bar, foo, \n baz  qux ")).toEqual(["foo", "Bar", "baz qux"]);

    const added = addReplacementRule(
      VOICEINK_DEFAULT_DICTIONARY,
      "CX code, see x code",
      "CX Code",
      "new-1",
    );
    expect(added.ok).toBe(true);
    if (!added.ok) return;
    expect(applyForkVoiceDictionaryToText("open see x code in CX code", added.dictionary)).toBe(
      "open CX Code in CX Code",
    );

    const duplicate = addReplacementRule(added.dictionary, "cxml", "Other", "new-2");
    expect(duplicate).toEqual({ ok: false, reason: "duplicate-trigger", trigger: "cxml" });

    const updated = updateReplacementRule(added.dictionary, "new-1", "CX code", "CX Code App");
    expect(updated.ok).toBe(true);
    if (!updated.ok) return;
    expect(applyForkVoiceDictionaryToText("open cx code", updated.dictionary)).toBe(
      "open CX Code App",
    );

    const trimmed = removeReplacementTrigger(updated.dictionary, "new-1", "CX code");
    expect(trimmed.replacements.find((rule) => rule.id === "new-1")).toBeUndefined();
  });

  it("adds, deduplicates, and removes vocabulary words and rules", () => {
    const { dictionary, added } = addVocabularyWords(
      VOICEINK_DEFAULT_DICTIONARY,
      "Tailscale, madcraft, Expo",
    );
    expect(added).toBe(2);
    expect(dictionary.vocabulary.slice(0, 2)).toEqual(["Tailscale", "Expo"]);

    const afterRemoveWord = removeVocabularyWord(dictionary, "tailscale");
    expect(afterRemoveWord.vocabulary).not.toContain("Tailscale");

    const afterRemoveRule = removeReplacementRule(afterRemoveWord, "vi-1");
    expect(afterRemoveRule.replacements.find((rule) => rule.id === "vi-1")).toBeUndefined();
  });

  it("produces valid SpeechCustomWords even with oversized entries or duplicate spellings", () => {
    const words = toSpeechCustomWords({
      replacements: [
        {
          id: "1",
          originals: ["a", "b", "c", "d", "e", "f", "g", "h", "i", "x".repeat(60)],
          replacement: "Target",
        },
        { id: "2", originals: ["long"], replacement: "y".repeat(60) },
      ],
      vocabulary: ["target", "ValidWord"],
    });
    expect(isSpeechCustomWords(words)).toBe(true);
    expect(words).toEqual([
      { term: "Target", aliases: ["a", "b", "c", "d", "e", "f", "g", "h"] },
      { term: "ValidWord", aliases: [] },
    ]);
  });

  it("sanitizes stored JSON and preserves intentionally emptied dictionaries", () => {
    expect(sanitizeForkVoiceDictionary(null)).toBeNull();
    expect(sanitizeForkVoiceDictionary({ replacements: [], vocabulary: [] })).toEqual({
      replacements: [],
      vocabulary: [],
    });
  });
});
