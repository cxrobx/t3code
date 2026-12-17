/** The most Voice Rewrite takes (~/Projects/voice-rewrite/app.py). */
export const MAX_DRAFT_LENGTH = 1_200;
const MIN_WORDS = 4;
const PLAIN_FENCES = new Set(["", "text", "txt", "plaintext", "md", "markdown"]);

function isProse(text: string): boolean {
  const words = text
    .split(/\s+/)
    .filter((word) => /^["'“‘(]?\p{L}[\p{L}'’-]*[\p{P}]*$/u.test(word));
  const all = text.split(/\s+/).filter(Boolean);
  return words.length >= MIN_WORDS && words.length / all.length >= 0.6;
}

/**
 * CX fork: the messages an agent drafted in its reply, which it writes as a quote or as a plain
 * code block. Code, command output and anything too long for Voice Rewrite are left out.
 */
export function findVoiceDrafts(markdown: string): ReadonlyArray<string> {
  const drafts: string[] = [];
  const add = (lines: ReadonlyArray<string>) => {
    const text = lines.join("\n").trim();
    if (text.length <= MAX_DRAFT_LENGTH && isProse(text) && !drafts.includes(text)) {
      drafts.push(text);
    }
  };
  let quote: string[] = [];
  let fence: { readonly mark: string; readonly plain: boolean; lines: string[] } | null = null;
  const endQuote = () => {
    if (quote.length > 0) add(quote);
    quote = [];
  };
  for (const line of markdown.split("\n")) {
    if (fence) {
      const close = /^\s*(`{3,}|~{3,})\s*$/.exec(line)?.[1];
      if (close?.startsWith(fence.mark)) {
        if (fence.plain) add(fence.lines);
        fence = null;
      } else fence.lines.push(line);
      continue;
    }
    const open = /^\s*(`{3,}|~{3,})\s*([^\s`]*)/.exec(line);
    if (open) {
      endQuote();
      fence = {
        mark: open[1] ?? "```",
        plain: PLAIN_FENCES.has((open[2] ?? "").toLowerCase()),
        lines: [],
      };
      continue;
    }
    const quoted = /^\s{0,3}>\s?(.*)$/.exec(line);
    if (quoted) quote.push(quoted[1] ?? "");
    else endQuote();
  }
  endQuote();
  return drafts;
}
