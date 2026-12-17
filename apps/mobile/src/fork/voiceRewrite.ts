import * as Schema from "effect/Schema";

import { forkVoiceRewriteUrl } from "./serviceUrls";

export type VoiceChannel = "outreach DM" | "casual text";

const Rewritten = Schema.Struct({
  rewrite: Schema.NullOr(Schema.String),
  notice: Schema.optional(Schema.NullOr(Schema.String)),
});
const decodeRewritten = Schema.decodeUnknownSync(Rewritten);

export type RewriteOutcome =
  | { readonly kind: "rewritten"; readonly text: string; readonly notice: string | null }
  | { readonly kind: "kept"; readonly notice: string | null }
  | { readonly kind: "busy" }
  | { readonly kind: "failed" };

/**
 * One rewrite from the model on the Mac mini. The service only takes requests from its own page's
 * origin, from a device signed in to Chris's tailnet. It keeps nothing unless told to on that page.
 */
export async function rewriteInVoice(
  draft: string,
  channel: VoiceChannel,
): Promise<RewriteOutcome> {
  const base = forkVoiceRewriteUrl();
  if (base === null) return { kind: "failed" };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 90_000);
  try {
    const response = await fetch(`${base}/rewrite`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: base },
      body: JSON.stringify({ channel, draft }),
      signal: controller.signal,
    });
    if (response.status === 503) return { kind: "busy" };
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const result = decodeRewritten(await response.json());
    const notice = result.notice || null;
    return result.rewrite === null
      ? { kind: "kept", notice }
      : { kind: "rewritten", text: result.rewrite, notice };
  } catch (error) {
    console.warn("[cx-fork] voice rewrite failed", error);
    return { kind: "failed" };
  } finally {
    clearTimeout(timer);
  }
}
