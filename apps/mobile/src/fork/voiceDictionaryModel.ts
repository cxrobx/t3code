import type { SpeechCustomWords } from "@t3tools/contracts/speech";

export interface ForkWordReplacement {
  readonly id: string;
  readonly originals: ReadonlyArray<string>;
  readonly replacement: string;
}

export interface ForkVoiceDictionary {
  readonly replacements: ReadonlyArray<ForkWordReplacement>;
  readonly vocabulary: ReadonlyArray<string>;
}

/** Copied from VoiceInk's dictionary store so CX Code starts with the same rules and terms. */
export const VOICEINK_DEFAULT_DICTIONARY: ForkVoiceDictionary = {
  replacements: [
    { id: "vi-1", originals: ["CXML"], replacement: "CXMail" },
    {
      id: "vi-2",
      originals: ["clog code", "Cloud Code", "clock code", "clawed code"],
      replacement: "Claude Code",
    },
    { id: "vi-3", originals: ["clod"], replacement: "claude" },
    { id: "vi-4", originals: ["codecs"], replacement: "codex" },
    {
      id: "vi-5",
      originals: ["cloud MD", "Claude MD", "CloudMD", "cloth MD"],
      replacement: "CLAUDE.md",
    },
    { id: "vi-6", originals: ["Cloud Desktop"], replacement: "Claude Desktop" },
    {
      id: "vi-7",
      originals: ["CloudFare", "CloudFair", "cloud fair"],
      replacement: "Cloudflare",
    },
    { id: "vi-8", originals: ["Anthropoc"], replacement: "Anthropic" },
    { id: "vi-9", originals: ["Whisper Flow", "Whisperflow"], replacement: "Wispr Flow" },
    { id: "vi-10", originals: ["voice ink"], replacement: "VoiceInk" },
    { id: "vi-11", originals: ["Ghosty"], replacement: "Ghostty" },
    { id: "vi-12", originals: ["M C P"], replacement: "MCP" },
    { id: "vi-13", originals: ["Zer MCP"], replacement: "Zen MCP" },
    { id: "vi-14", originals: ["play right"], replacement: "Playwright" },
    { id: "vi-15", originals: ["CX tasks", "CX task"], replacement: "CXTasks" },
    { id: "vi-16", originals: ["sub-Asian"], replacement: "sub-agent" },
  ],
  vocabulary: [
    "Madcraft",
    "CXMail",
    "CX Mail",
    "claude code",
    "claude",
    "codex",
    "claude.md",
    "mythos",
    "herdr",
  ],
};

export const normalizeDictionaryEntry = (value: string): string =>
  value.replace(/\s+/gu, " ").trim();

export const dictionaryKey = (value: string): string =>
  normalizeDictionaryEntry(value).normalize("NFC").toLocaleLowerCase();

export function parseDictionaryList(input: string): string[] {
  const seen = new Set<string>();
  const items: string[] = [];
  for (const part of input.split(/[,\n]/)) {
    const cleaned = normalizeDictionaryEntry(part);
    const key = dictionaryKey(cleaned);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    items.push(cleaned);
  }
  return items;
}

export function sanitizeForkVoiceDictionary(raw: unknown): ForkVoiceDictionary | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const candidate = raw as { replacements?: unknown; vocabulary?: unknown };
  if (!Array.isArray(candidate.replacements) || !Array.isArray(candidate.vocabulary)) return null;

  const seenTriggers = new Set<string>();
  const seenIds = new Set<string>();
  const replacements: ForkWordReplacement[] = [];
  for (let index = 0; index < candidate.replacements.length; index += 1) {
    const entry = candidate.replacements[index];
    if (typeof entry !== "object" || entry === null) continue;
    const record = entry as { id?: unknown; originals?: unknown; replacement?: unknown };
    if (!Array.isArray(record.originals) || typeof record.replacement !== "string") continue;
    const replacement = normalizeDictionaryEntry(record.replacement);
    if (!replacement) continue;
    const originals: string[] = [];
    for (const rawOriginal of record.originals) {
      if (typeof rawOriginal !== "string") continue;
      const original = normalizeDictionaryEntry(rawOriginal);
      const key = dictionaryKey(original);
      if (!key || seenTriggers.has(key)) continue;
      seenTriggers.add(key);
      originals.push(original);
    }
    if (originals.length === 0) continue;
    let id = typeof record.id === "string" && record.id.trim() ? record.id.trim() : `r-${index}`;
    while (seenIds.has(id)) id = `${id}-${index}`;
    seenIds.add(id);
    replacements.push({ id, originals, replacement });
  }

  const seenVocab = new Set<string>();
  const vocabulary: string[] = [];
  for (const rawWord of candidate.vocabulary) {
    if (typeof rawWord !== "string") continue;
    const word = normalizeDictionaryEntry(rawWord);
    const key = dictionaryKey(word);
    if (!key || seenVocab.has(key)) continue;
    seenVocab.add(key);
    vocabulary.push(word);
  }

  return { replacements, vocabulary };
}

export type ReplacementMutationResult =
  | { readonly ok: true; readonly dictionary: ForkVoiceDictionary }
  | {
      readonly ok: false;
      readonly reason: "empty-original" | "empty-replacement" | "duplicate-trigger";
      readonly trigger?: string;
    };

function findConflictingTrigger(
  replacements: ReadonlyArray<ForkWordReplacement>,
  originals: ReadonlyArray<string>,
  ignoreId?: string,
): string | null {
  const existing = new Set<string>();
  for (const rule of replacements) {
    if (rule.id === ignoreId) continue;
    for (const trigger of rule.originals) existing.add(dictionaryKey(trigger));
  }
  for (const trigger of originals) {
    if (existing.has(dictionaryKey(trigger))) return trigger;
  }
  return null;
}

export function addReplacementRule(
  dictionary: ForkVoiceDictionary,
  originalsInput: string,
  replacementInput: string,
  id: string,
): ReplacementMutationResult {
  const originals = parseDictionaryList(originalsInput);
  if (originals.length === 0) return { ok: false, reason: "empty-original" };
  const replacement = normalizeDictionaryEntry(replacementInput);
  if (!replacement) return { ok: false, reason: "empty-replacement" };
  const conflict = findConflictingTrigger(dictionary.replacements, originals);
  if (conflict !== null) return { ok: false, reason: "duplicate-trigger", trigger: conflict };
  return {
    ok: true,
    dictionary: {
      ...dictionary,
      replacements: [{ id, originals, replacement }, ...dictionary.replacements],
    },
  };
}

export function updateReplacementRule(
  dictionary: ForkVoiceDictionary,
  id: string,
  originalsInput: string,
  replacementInput: string,
): ReplacementMutationResult {
  const originals = parseDictionaryList(originalsInput);
  if (originals.length === 0) return { ok: false, reason: "empty-original" };
  const replacement = normalizeDictionaryEntry(replacementInput);
  if (!replacement) return { ok: false, reason: "empty-replacement" };
  const conflict = findConflictingTrigger(dictionary.replacements, originals, id);
  if (conflict !== null) return { ok: false, reason: "duplicate-trigger", trigger: conflict };
  return {
    ok: true,
    dictionary: {
      ...dictionary,
      replacements: dictionary.replacements.map((rule) =>
        rule.id === id ? { id, originals, replacement } : rule,
      ),
    },
  };
}

export function removeReplacementTrigger(
  dictionary: ForkVoiceDictionary,
  id: string,
  trigger: string,
): ForkVoiceDictionary {
  const targetKey = dictionaryKey(trigger);
  return {
    ...dictionary,
    replacements: dictionary.replacements.flatMap((rule) => {
      if (rule.id !== id) return [rule];
      const nextOriginals = rule.originals.filter((item) => dictionaryKey(item) !== targetKey);
      return nextOriginals.length > 0 ? [{ ...rule, originals: nextOriginals }] : [];
    }),
  };
}

export function removeReplacementRule(
  dictionary: ForkVoiceDictionary,
  id: string,
): ForkVoiceDictionary {
  return {
    ...dictionary,
    replacements: dictionary.replacements.filter((rule) => rule.id !== id),
  };
}

export function addVocabularyWords(
  dictionary: ForkVoiceDictionary,
  input: string,
): { readonly dictionary: ForkVoiceDictionary; readonly added: number } {
  const existing = new Set(dictionary.vocabulary.map(dictionaryKey));
  const additions = parseDictionaryList(input).filter((word) => {
    const key = dictionaryKey(word);
    if (existing.has(key)) return false;
    existing.add(key);
    return true;
  });
  if (additions.length === 0) return { dictionary, added: 0 };
  return {
    dictionary: {
      ...dictionary,
      vocabulary: [...additions, ...dictionary.vocabulary],
    },
    added: additions.length,
  };
}

export function removeVocabularyWord(
  dictionary: ForkVoiceDictionary,
  word: string,
): ForkVoiceDictionary {
  const targetKey = dictionaryKey(word);
  return {
    ...dictionary,
    vocabulary: dictionary.vocabulary.filter((entry) => dictionaryKey(entry) !== targetKey),
  };
}

/**
 * Maps the VoiceInk-style dictionary to the server's `SpeechCustomWords` contract (<= 100 entries,
 * <= 50 chars per spelling, <= 8 aliases per entry, globally unique case-insensitive spellings).
 */
export function toSpeechCustomWords(dictionary: ForkVoiceDictionary): SpeechCustomWords {
  const MAX_ENTRIES = 100;
  const MAX_LENGTH = 50;
  const MAX_ALIASES = 8;
  const claimed = new Set<string>();
  const byTermKey = new Map<string, { term: string; aliases: string[] }>();
  const ordered: Array<{ term: string; aliases: string[] }> = [];

  for (const rule of dictionary.replacements) {
    const term = normalizeDictionaryEntry(rule.replacement);
    const termKey = dictionaryKey(term);
    if (!term || term.length > MAX_LENGTH) continue;
    let bucket = byTermKey.get(termKey);
    if (!bucket) {
      if (claimed.has(termKey) || ordered.length >= MAX_ENTRIES) continue;
      claimed.add(termKey);
      bucket = { term, aliases: [] };
      byTermKey.set(termKey, bucket);
      ordered.push(bucket);
    }
    for (const rawAlias of rule.originals) {
      if (bucket.aliases.length >= MAX_ALIASES) break;
      const alias = normalizeDictionaryEntry(rawAlias);
      const aliasKey = dictionaryKey(alias);
      if (!alias || alias.length > MAX_LENGTH || claimed.has(aliasKey)) continue;
      claimed.add(aliasKey);
      bucket.aliases.push(alias);
    }
  }

  for (const rawWord of dictionary.vocabulary) {
    if (ordered.length >= MAX_ENTRIES) break;
    const term = normalizeDictionaryEntry(rawWord);
    const termKey = dictionaryKey(term);
    if (!term || term.length > MAX_LENGTH || claimed.has(termKey)) continue;
    claimed.add(termKey);
    ordered.push({ term, aliases: [] });
  }

  return ordered;
}

// Hermes supports standard ES2018 Unicode property escapes (`u` flag), not ES2024 `v` set subtraction.
const UNSPACED_SCRIPTS_PATTERN =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}]/u;
const UNSPACED_CLASS =
  "\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}\\p{Script=Thai}";
const LEFT_BOUNDARY = `(?<=(?:^|[^\\p{L}\\p{M}\\p{N}_]|[${UNSPACED_CLASS}]))`;
const RIGHT_BOUNDARY = `(?=(?:$|[^\\p{L}\\p{M}\\p{N}_]|[${UNSPACED_CLASS}]))`;

const ASCII_SIMPLE = /^[a-z0-9]+$/i;
const NON_ALNUM = /[^\p{L}\p{N}]+/gu;
const ALPHA_ONLY = /^[a-z]+$/i;
const POSSESSIVE = /['’]s$/iu;
const INNER_POSSESSIVE = /['’]s(?=\s)/giu;
const HORIZONTAL_SPACE = /^[\t\p{Zs}]+$/u;
const VALID_TOKEN = /^[\p{L}\p{M}\p{N}'’-]+$/u;
const TOKEN_PATTERN =
  /[\p{L}\p{M}\p{N}](?:[^\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}]*[\p{L}\p{M}\p{N}])?/gu;

const SOUNDEX_MAP: Readonly<Record<string, string>> = {
  B: "1",
  F: "1",
  P: "1",
  V: "1",
  C: "2",
  G: "2",
  J: "2",
  K: "2",
  Q: "2",
  S: "2",
  X: "2",
  Z: "2",
  D: "3",
  T: "3",
  L: "4",
  M: "5",
  N: "5",
  R: "6",
};

function soundex(value: string): string {
  const upper = value.toUpperCase();
  const first = upper[0] ?? "";
  let previous = SOUNDEX_MAP[first] ?? "0";
  let result = first;
  for (let i = 1; i < upper.length && result.length < 4; i += 1) {
    const next = SOUNDEX_MAP[upper[i]!] ?? "0";
    if (next !== "0" && next !== previous) result += next;
    previous = next;
  }
  return `${result}000`.slice(0, 4);
}

function matchKey(value: string): string {
  return ASCII_SIMPLE.test(value)
    ? value.toLocaleLowerCase()
    : value.replace(NON_ALNUM, "").toLocaleLowerCase();
}

function preserveCase(original: string, replacement: string): string {
  if (
    replacement === replacement.toLowerCase() &&
    original.toLocaleLowerCase() === replacement &&
    original !== replacement
  ) {
    return original;
  }
  const letters = [...original].filter((character) => /\p{L}/u.test(character));
  if (letters.length > 0 && letters.every((character) => character === character.toUpperCase())) {
    return replacement.toUpperCase();
  }
  const firstLetter = [...original].find((character) => /\p{L}/u.test(character));
  if (
    firstLetter &&
    firstLetter === firstLetter.toUpperCase() &&
    replacement === replacement.toLowerCase()
  ) {
    const [first = "", ...rest] = [...replacement];
    return first.toUpperCase() + rest.join("");
  }
  return replacement;
}

function innerPossessives(value: string): number {
  if (!value.includes("'") && !value.includes("’")) return 0;
  return value.match(INNER_POSSESSIVE)?.length ?? 0;
}

const escapePattern = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const foldApostrophes = (value: string) => value.replaceAll("’", "'");
const escapeSpelling = (value: string) => escapePattern(value).replace(/['’]/g, "['’]");

interface VocabKey {
  readonly word: string;
  readonly exactLower: string;
  readonly key: string;
  readonly innerPossessives: number;
  readonly hasPossessive: boolean;
  readonly isAlpha: boolean;
  readonly soundex: string;
}

function buildVocabularyKeys(dictionary: ForkVoiceDictionary): VocabKey[] {
  // If a lowercase vocabulary word matches a replacement target with explicit casing (e.g.
  // `claude.md` and `CLAUDE.md`), keep the replacement's casing without adding unrelated targets.
  const replacementCasing = new Map<string, string>();
  for (const rule of dictionary.replacements) {
    const target = normalizeDictionaryEntry(rule.replacement);
    if (!target || target === target.toLowerCase()) continue;
    const key = dictionaryKey(target);
    if (!replacementCasing.has(key)) replacementCasing.set(key, target);
  }

  const seenWords = new Set<string>();
  const words: string[] = [];
  for (const rawWord of dictionary.vocabulary) {
    const normalized = normalizeDictionaryEntry(rawWord);
    const key = dictionaryKey(normalized);
    if (!normalized || normalized.length > 50 || seenWords.has(key)) continue;
    seenWords.add(key);
    const word =
      normalized === normalized.toLowerCase()
        ? (replacementCasing.get(key) ?? normalized)
        : normalized;
    words.push(word);
  }

  return words.flatMap((word) => {
    const sources = [word];
    if (word.includes("&")) sources.push(word.replaceAll("&", " and "));
    const keys = sources.flatMap((source) => {
      const key = matchKey(source);
      const lostSymbols = key !== source.replace(/\s+/gu, "").toLocaleLowerCase();
      return key.length < 2 && lostSymbols ? [] : [key];
    });
    const wordInner = innerPossessives(word);
    const wordPossessive = POSSESSIVE.test(word);
    const exactLower = word.toLocaleLowerCase();
    return [...new Set(keys)]
      .filter((key) => ASCII_SIMPLE.test(key))
      .map((key) => {
        const isAlpha = ALPHA_ONLY.test(key);
        return {
          word,
          exactLower,
          key,
          innerPossessives: wordInner,
          hasPossessive: wordPossessive,
          isAlpha,
          soundex: isAlpha ? soundex(key) : "",
        };
      });
  });
}

function makeVocabularyCorrector(dictionary: ForkVoiceDictionary): (text: string) => string {
  const MATCH_THRESHOLD = 0.18;
  const keys = buildVocabularyKeys(dictionary);
  if (keys.length === 0) return (text) => text;

  let prevRow = new Int32Array(64);
  let currRow = new Int32Array(64);
  const editDistance = (left: string, right: string) => {
    const rightLen = right.length;
    if (rightLen + 1 > prevRow.length) {
      prevRow = new Int32Array(rightLen + 1);
      currRow = new Int32Array(rightLen + 1);
    }
    for (let j = 0; j <= rightLen; j += 1) prevRow[j] = j;
    for (let i = 0; i < left.length; i += 1) {
      currRow[0] = i + 1;
      const leftChar = left.charCodeAt(i);
      for (let j = 0; j < rightLen; j += 1) {
        const sub = prevRow[j]! + (leftChar === right.charCodeAt(j) ? 0 : 1);
        const ins = currRow[j]! + 1;
        const del = prevRow[j + 1]! + 1;
        currRow[j + 1] = sub < ins ? (sub < del ? sub : del) : ins < del ? ins : del;
      }
      const swap = prevRow;
      prevRow = currRow;
      currRow = swap;
    }
    return prevRow[rightLen]!;
  };

  type Match = { readonly word: string; readonly score: number; readonly suffix: string };
  const bestMatch = (phrase: string): Match | undefined => {
    const key = matchKey(phrase);
    const hasApostrophe = phrase.includes("'") || phrase.includes("’");
    const suffix = hasApostrophe ? (phrase.match(POSSESSIVE)?.[0] ?? "") : "";
    const stem = suffix ? key.slice(0, -1) : key;
    if (!ASCII_SIMPLE.test(stem) || stem.length > 50) return undefined;
    const phraseLower = (suffix ? phrase.slice(0, -suffix.length) : phrase).toLocaleLowerCase();
    const inner = hasApostrophe ? innerPossessives(phrase) : 0;
    const keyIsAlpha = ALPHA_ONLY.test(key);
    const stemIsAlpha = suffix ? ALPHA_ONLY.test(stem) : keyIsAlpha;
    let keySoundex: string | undefined;
    let stemSoundex: string | undefined;
    let best: Match | undefined;
    for (let i = 0; i < keys.length; i += 1) {
      const custom = keys[i]!;
      if (inner > 0 && inner > custom.innerPossessives) continue;
      const keepSuffix = suffix !== "" && !custom.hasPossessive;
      const candidate = keepSuffix ? stem : key;
      const candLen = candidate.length;
      const custLen = custom.key.length;
      if (candLen === custLen && candidate === custom.key) {
        // Prefer an exact surface match (e.g. "CX Mail" over "CXMail") when both exist.
        if ((keepSuffix ? phraseLower : phrase.toLocaleLowerCase()) === custom.exactLower) {
          return { word: custom.word, score: 0, suffix: keepSuffix ? suffix : "" };
        }
        if (!best || best.score > 0) {
          best = { word: custom.word, score: 0, suffix: keepSuffix ? suffix : "" };
        }
        continue;
      }
      if (best && best.score === 0) continue;
      if (candLen < 4 || custLen < 4) continue;
      const longest = candLen > custLen ? candLen : custLen;
      const lenDiff = candLen > custLen ? candLen - custLen : custLen - candLen;
      if (lenDiff > (longest * 0.25 > 2 ? longest * 0.25 : 2)) continue;
      const distance = editDistance(candidate, custom.key) / longest;
      if (distance >= 0.6) continue;
      let score = distance;
      if (custom.isAlpha && (keepSuffix ? stemIsAlpha : keyIsAlpha)) {
        const candSoundex = keepSuffix
          ? (stemSoundex ??= soundex(stem))
          : (keySoundex ??= soundex(key));
        if (candSoundex === custom.soundex) score = distance * 0.3;
      }
      if (score < MATCH_THRESHOLD && (!best || score < best.score)) {
        best = { word: custom.word, score, suffix: keepSuffix ? suffix : "" };
      }
    }
    return best;
  };

  return (text: string): string => {
    const tokens: { start: number; end: number }[] = [];
    for (const match of text.matchAll(TOKEN_PATTERN)) {
      if (!UNSPACED_SCRIPTS_PATTERN.test(match[0]) && VALID_TOKEN.test(match[0])) {
        tokens.push({ start: match.index, end: match.index + match[0].length });
      }
    }
    if (tokens.length === 0) return text;
    const joined = new Uint8Array(tokens.length);
    for (let i = 0; i + 1 < tokens.length; i += 1) {
      if (HORIZONTAL_SPACE.test(text.slice(tokens[i]!.end, tokens[i + 1]!.start))) joined[i] = 1;
    }
    const output: string[] = [];
    let cursor = 0;
    for (let index = 0; index < tokens.length;) {
      let maxCount = 1;
      const limit = Math.min(4, tokens.length - index);
      while (maxCount < limit && joined[index + maxCount - 1] === 1) maxCount += 1;
      let best: (Match & { readonly count: number }) | undefined;
      for (let count = maxCount; count >= 1; count -= 1) {
        const match = bestMatch(text.slice(tokens[index]!.start, tokens[index + count - 1]!.end));
        if (
          match &&
          (!best || match.score < best.score || (match.score === best.score && count < best.count))
        ) {
          best = { count, ...match };
        }
      }
      if (!best) {
        index += 1;
        continue;
      }
      const first = tokens[index]!;
      const last = tokens[index + best.count - 1]!;
      output.push(
        text.slice(cursor, first.start),
        preserveCase(text.slice(first.start, last.end - best.suffix.length), best.word),
        best.suffix,
      );
      cursor = last.end;
      index += best.count;
    }
    output.push(text.slice(cursor));
    return output.join("");
  };
}

export function makeForkVoiceDictionaryCorrector(
  dictionary: ForkVoiceDictionary,
): (text: string) => string {
  const applyVocabulary = makeVocabularyCorrector(dictionary);
  const triggers = dictionary.replacements
    .flatMap(({ originals, replacement }) =>
      originals
        .map((original) => ({ original: normalizeDictionaryEntry(original), replacement }))
        .filter(({ original }) => original.length > 0),
    )
    .sort((left, right) => right.original.length - left.original.length);

  if (triggers.length === 0) return applyVocabulary;

  const lookup = new Map<string, string>();
  const foldedLookup = new Map<string, string>();
  const branches: string[] = [];
  const seenBranches = new Set<string>();

  for (const { original, replacement } of triggers) {
    const lower = original.toLocaleLowerCase();
    const folded = foldApostrophes(lower);
    if (!lookup.has(lower)) lookup.set(lower, replacement);
    if (!foldedLookup.has(folded)) foldedLookup.set(folded, replacement);
    const escaped = escapeSpelling(original);
    const branch = UNSPACED_SCRIPTS_PATTERN.test(original)
      ? escaped
      : `${LEFT_BOUNDARY}${escaped}${RIGHT_BOUNDARY}`;
    if (!seenBranches.has(branch)) {
      seenBranches.add(branch);
      branches.push(branch);
    }
  }

  const pattern = new RegExp(`(?:${branches.join("|")})`, "giu");

  return (text: string): string => {
    if (!text) return text;
    let output = "";
    let cursor = 0;
    for (const match of text.matchAll(pattern)) {
      output += applyVocabulary(text.slice(cursor, match.index));
      const matched = match[0].toLocaleLowerCase();
      output += lookup.get(matched) ?? foldedLookup.get(foldApostrophes(matched)) ?? match[0];
      cursor = match.index + match[0].length;
    }
    return output + applyVocabulary(text.slice(cursor));
  };
}

let cachedDictionary: ForkVoiceDictionary | null = null;
let cachedCorrector: ((text: string) => string) | null = null;

export function applyForkVoiceDictionaryToText(
  text: string,
  dictionary: ForkVoiceDictionary,
): string {
  if (!text) return text;
  if (cachedDictionary !== dictionary || cachedCorrector === null) {
    cachedDictionary = dictionary;
    cachedCorrector = makeForkVoiceDictionaryCorrector(dictionary);
  }
  return cachedCorrector(text);
}
