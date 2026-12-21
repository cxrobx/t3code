const fs = require("node:fs");
const path = require("node:path");
const { withDangerousMod, withInfoPlist } = require("expo/config-plugins");

// CX fork (applied by fork.config.ts): several windows, each its own React surface on one JS runtime.
// Expo forwards each scene's life-cycle events to app delegate subscribers as app events; they
// are gated to app-wide transitions so closing one window doesn't look like the app backgrounding.
const NEW_WINDOW_SHORTCUT = "fork.new-window";
const MARKER = "// CX fork: multiple windows";
const EXTENSION_POINT = "  // Extension point for config plugins.\n";

const SCENE_DELEGATE_ADDITIONS = `  ${MARKER} (apps/mobile/plugins/withForkMultipleWindows.cjs).
  private static let forkNewWindowShortcut = "${NEW_WINDOW_SHORTCUT}"
  // What the app delegate subscribers were last told, so they only hear app-wide transitions.
  private static var forkForwardedForeground = false
  private static var forkForwardedActive = false

  private func forkOtherScene(of scene: UIScene, isIn states: [UIScene.ActivationState]) -> Bool {
    UIApplication.shared.connectedScenes.contains { other in
      other !== scene && other is UIWindowScene && states.contains(other.activationState)
    }
  }

  override func sceneWillEnterForeground(_ scene: UIScene) {
    guard !Self.forkForwardedForeground else { return }
    Self.forkForwardedForeground = true
    super.sceneWillEnterForeground(scene)
  }

  override func sceneDidBecomeActive(_ scene: UIScene) {
    // Code that reads the app delegate's window (expo-system-ui) follows the window in use.
    if let window, let provider = UIApplication.shared.delegate as? ExpoReactNativeFactoryProvider {
      provider.window = window
    }
    guard !Self.forkForwardedActive else { return }
    Self.forkForwardedActive = true
    super.sceneDidBecomeActive(scene)
  }

  override func sceneWillResignActive(_ scene: UIScene) {
    guard Self.forkForwardedActive, !forkOtherScene(of: scene, isIn: [.foregroundActive]) else {
      return
    }
    Self.forkForwardedActive = false
    super.sceneWillResignActive(scene)
  }

  override func sceneDidEnterBackground(_ scene: UIScene) {
    guard Self.forkForwardedForeground,
      !forkOtherScene(of: scene, isIn: [.foregroundActive, .foregroundInactive])
    else { return }
    Self.forkForwardedForeground = false
    super.sceneDidEnterBackground(scene)
  }

  override func sceneDidDisconnect(_ scene: UIScene) {
    let closing = window
    super.sceneDidDisconnect(scene)
    guard let provider = UIApplication.shared.delegate as? ExpoReactNativeFactoryProvider,
      closing != nil, provider.window === closing
    else { return }
    provider.window = UIApplication.shared.connectedScenes
      .compactMap { ($0 as? UIWindowScene)?.keyWindow }
      .first { $0 !== closing }
  }

  override func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
    let newWindow = URLContexts.filter { $0.url.host == "new-window" }
    if !newWindow.isEmpty { Self.forkRequestNewWindow(from: scene as? UIWindowScene) }
    let rest = URLContexts.subtracting(newWindow)
    if !rest.isEmpty { super.scene(scene, openURLContexts: rest) }
  }

  override func windowScene(
    _ windowScene: UIWindowScene,
    performActionFor shortcutItem: UIApplicationShortcutItem,
    completionHandler: @escaping (Bool) -> Void
  ) {
    guard shortcutItem.type == Self.forkNewWindowShortcut else {
      super.windowScene(windowScene, performActionFor: shortcutItem, completionHandler: completionHandler)
      return
    }
    Self.forkRequestNewWindow(from: windowScene)
    completionHandler(true)
  }

#if targetEnvironment(simulator)
  // simctl openurl stops at a confirmation sheet, so tests open a window with a launch argument:
  // simctl launch <device> <bundle id> -CXForkTestNewWindow YES
  override func scene(
    _ scene: UIScene,
    willConnectTo session: UISceneSession,
    options connectionOptions: UIScene.ConnectionOptions
  ) {
    super.scene(scene, willConnectTo: session, options: connectionOptions)
    let open = UIApplication.shared.connectedScenes.count
    NSLog("[cx-fork] window connected, %ld open", open)
    if open == 1, UserDefaults.standard.bool(forKey: "CXForkTestNewWindow") {
      DispatchQueue.main.asyncAfter(deadline: .now() + 3) {
        Self.forkRequestNewWindow(from: scene as? UIWindowScene)
      }
    }
  }
#endif

  /// Fails where iOS has no room for a second window, such as the iPhone Duo's outer display.
  private static func forkRequestNewWindow(from scene: UIWindowScene?) {
    let options = UIScene.ActivationRequestOptions()
    options.requestingScene = scene
    let request = UISceneSessionActivationRequest(role: .windowApplication, userActivity: nil, options: options)
    UIApplication.shared.activateSceneSession(for: request) { error in
      NSLog("[cx-fork] new window unavailable: %@", error.localizedDescription)
    }
  }
`;

function withMultipleScenes(config) {
  return withInfoPlist(config, (modConfig) => {
    const plist = modConfig.modResults;
    plist.UIApplicationSceneManifest = {
      ...plist.UIApplicationSceneManifest,
      UIApplicationSupportsMultipleScenes: true,
    };
    // New Window is a dynamic quick action (src/fork/appShortcutsModel.ts), so it sits below the
    // threads that need Chris. A static item here would always be listed first and take a slot.
    const shortcuts = (plist.UIApplicationShortcutItems ?? []).filter(
      (item) => item.UIApplicationShortcutItemType !== NEW_WINDOW_SHORTCUT,
    );
    if (shortcuts.length > 0) plist.UIApplicationShortcutItems = shortcuts;
    else delete plist.UIApplicationShortcutItems;
    return modConfig;
  });
}

function withForkSceneDelegate(config) {
  return withDangerousMod(config, [
    "ios",
    (modConfig) => {
      const { platformProjectRoot, projectName } = modConfig.modRequest;
      const file = path.join(platformProjectRoot, projectName, "SceneDelegate.swift");
      const source = fs.readFileSync(file, "utf8");
      if (source.includes(MARKER)) return modConfig;
      if (!source.includes(EXTENSION_POINT)) {
        throw new Error(
          `withForkMultipleWindows: ${file} no longer has Expo's extension point; update the plugin.`,
        );
      }
      fs.writeFileSync(file, source.replace(EXTENSION_POINT, SCENE_DELEGATE_ADDITIONS));
      return modConfig;
    },
  ]);
}

module.exports = function withForkMultipleWindows(config) {
  return withForkSceneDelegate(withMultipleScenes(config));
};
