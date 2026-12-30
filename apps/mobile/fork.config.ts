import type { ExpoConfig } from "expo/config";

/**
 * CX fork: build identity for a personal, unofficial build of this app.
 *
 * Every fork-only build setting lives here so upstream merges touch one line of app.config.ts.
 * It does nothing unless CXFORK_IOS_BUNDLE_ID is set, so upstream's config tests and builds are
 * unchanged. fork/build-ios.sh sets the values from fork/cx.env.
 */
const UPSTREAM_BUNDLE_ID = /com\.t3tools\.t3code(?:\.dev|\.preview)?/g;

export function applyForkConfig(
  config: ExpoConfig,
  env: Readonly<Record<string, string | undefined>>,
): ExpoConfig {
  const bundleId = env.CXFORK_IOS_BUNDLE_ID?.trim();
  if (!bundleId) return config;
  const teamId = env.CXFORK_APPLE_TEAM_ID?.trim();
  if (!teamId)
    throw new Error("CXFORK_APPLE_TEAM_ID is required when CXFORK_IOS_BUNDLE_ID is set.");

  // Every upstream identifier (app, widgets, share extension, app group, keychain group) is derived
  // from the bundle ID, so one rewrite moves them all to identifiers this team can sign.
  const rewritten = JSON.parse(
    JSON.stringify(config)
      .replace(UPSTREAM_BUNDLE_ID, bundleId)
      // The widget gallery names the app; T3 Code stays where it names the server.
      .replace(/active T3 Code agents/g, "active CX Code agents"),
  ) as ExpoConfig;

  const pushBridgeUrl = env.CXFORK_PUSH_BRIDGE_URL?.trim();
  // Only the fork's iOS build reads the token from the Keychain; sync.sh's config checks run without it.
  const pushBridgeToken = env.CXFORK_PUSH_BRIDGE_TOKEN?.trim();

  return {
    ...rewritten,
    name: env.CXFORK_APP_NAME?.trim() || rewritten.name,
    // Push and Live Activities from the CX Code push bridge on the Mac mini (fork/push-bridge).
    extra: {
      ...rewritten.extra,
      cxPushBridge:
        pushBridgeUrl && pushBridgeToken ? { url: pushBridgeUrl, token: pushBridgeToken } : null,
      // Chris's services on the Mac mini, reachable only on his tailnet.
      cxInboxUrl: env.CXFORK_INBOX_URL?.trim() || null,
      cxVoiceRewriteUrl: env.CXFORK_VOICE_REWRITE_URL?.trim() || null,
    },
    icon: "./assets/fork/cx-code-icon.png",
    // The official app also claims t3code://, so links from Chris's other apps (CXMail) use
    // cxcode:// to reach this build. t3code stays first: Linking.createURL and sign-in use it.
    scheme: [...[rewritten.scheme ?? []].flat(), "cxcode"],
    // Upstream's Expo OTA updates would replace this build's JavaScript with the official bundle,
    // silently undoing the fork's patches.
    updates: { ...rewritten.updates, enabled: false },
    // Several windows side by side on the iPhone Duo and iPad.
    // Siri and Action-button commands, and the share sheet's fire-and-forget box.
    plugins: [
      ...withForkShareBox((rewritten.plugins ?? []).map(withFullScreenSplash)),
      "./plugins/withForkMultipleWindows.cjs",
      "./plugins/withForkAppIntents.cjs",
      ...withForkQuickSend(rewritten.plugins ?? []),
    ],
    ios: {
      ...rewritten.ios,
      appleTeamId: teamId,
      // The CX Code icon (polished-chrome "CX" in T3's wide geometric lettering, made with GPT Image 2.6) instead of T3's Icon Composer project.
      icon: "./assets/fork/cx-code-icon.png",
      // The official domains' apple-app-site-association files only list the official app.
      associatedDomains: [],
      // Device builds are development-signed, so push tokens are sandbox ones; expo-notifications
      // would write "production" for this app variant. The push bridge defaults to sandbox too.
      entitlements: { ...rewritten.ios?.entitlements, "aps-environment": "development" },
    },
  };
}

type PluginEntry = NonNullable<ExpoConfig["plugins"]>[number];

/**
 * Mods run in reverse order, so the share box goes just before the extension's display-name plugin
 * (itself registered before expo-sharing) to run once the extension exists. Personal Team builds have
 * no extension, and no box.
 */
function withForkShareBox(plugins: PluginEntry[]): PluginEntry[] {
  const at = plugins.indexOf("./plugins/withShareExtensionDisplayName.cjs");
  return at < 0
    ? plugins
    : [...plugins.slice(0, at), "./plugins/withForkShareBox.cjs", ...plugins.slice(at)];
}

/** The share sheet's one-tap action is an extension too, so Personal Team builds go without it. */
function withForkQuickSend(plugins: PluginEntry[]): PluginEntry[] {
  return plugins.includes("./plugins/withShareExtensionDisplayName.cjs")
    ? ["./plugins/withForkQuickSend.cjs"]
    : [];
}

/**
 * The CX nebula splash is a tall image (fork/welcome-art.py) that covers the screen. Cover fits its
 * width to the window at any phone shape, which is where Welcome expects frame 0 of its art.
 */
function withFullScreenSplash(plugin: PluginEntry): PluginEntry {
  if (!Array.isArray(plugin) || plugin[0] !== "expo-splash-screen") return plugin;
  const options = (plugin[1] ?? {}) as Record<string, unknown> & { ios?: Record<string, unknown> };
  return [plugin[0], { ...options, ios: { ...options.ios, resizeMode: "cover" } }];
}
