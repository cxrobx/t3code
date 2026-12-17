import type { ReferenceAutolinker } from "@t3tools/client-runtime/pull-request-references";

import { nativePullRequestMarkdown } from "../features/pull-requests/pullRequestAutolinks";

// CXTasks numbers have at least two digits; T1 to T9 are ordinary prose. A path, a longer word or a
// hyphenated code (T69-B) is something else.
const TASK = /(?<![\w/.#-])T\d{2,4}(?![\w/-])/g;

const taskLinks: ReferenceAutolinker = Object.assign(
  (text: string) =>
    [...text.matchAll(TASK)].map((match) => ({
      index: match.index,
      text: match[0],
      label: match[0],
      kind: "reference" as const,
      url: `cxtasks://task/${match[0]}`,
    })),
  { candidate: /\bT\d{2}/ },
);

export function linkTaskNumbers(markdown: string): string {
  return nativePullRequestMarkdown(markdown, taskLinks, false).markdown;
}
