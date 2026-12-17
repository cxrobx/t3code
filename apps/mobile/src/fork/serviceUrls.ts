import Constants from "expo-constants";

function extraUrl(name: "cxInboxUrl" | "cxVoiceRewriteUrl"): string | null {
  const value: unknown = Constants.expoConfig?.extra?.[name];
  return typeof value === "string" && value.length > 0 ? value.replace(/\/+$/, "") : null;
}

/** CX fork: the T3 Inbox service on the Mac mini, which reads, routes and sends shared items. */
export const forkInboxUrl = () => extraUrl("cxInboxUrl");
/** CX fork: the Voice Rewrite service on the Mac mini. */
export const forkVoiceRewriteUrl = () => extraUrl("cxVoiceRewriteUrl");
