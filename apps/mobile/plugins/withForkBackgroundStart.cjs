const fs = require("node:fs");
const path = require("node:path");
const { withDangerousMod } = require("expo/config-plugins");

// CX fork (applied by fork.config.ts): an answer given from a notification can launch the app with
// no window, and Expo starts React Native from the window's scene. This starts the JavaScript
// runtime on its own; a window that opens later reuses it (RCTRootViewFactory keeps one host).
const MARKER = "// CX fork: background start";
const ANCHOR = "    reactNativeFactory = factory\n";

const ADDITION = `${ANCHOR}
    ${MARKER} (apps/mobile/plugins/withForkBackgroundStart.cjs).
    NotificationCenter.default.addObserver(
      forName: Notification.Name("CXForkStartReactNative"), object: nil, queue: .main
    ) { [weak self] _ in
      guard let factory = self?.reactNativeFactory, factory.rootViewFactory.reactHost == nil else {
        return
      }
      NSLog("[cx-fork] starting React Native without a window")
      factory.rootViewFactory.initializeReactHost(
        launchOptions: nil,
        bundleConfiguration: factory.bundleConfiguration,
        devMenuConfiguration: factory.devMenuConfiguration
      )
    }
`;

module.exports = function withForkBackgroundStart(config) {
  return withDangerousMod(config, [
    "ios",
    (modConfig) => {
      const { platformProjectRoot, projectName } = modConfig.modRequest;
      const file = path.join(platformProjectRoot, projectName, "AppDelegate.swift");
      const source = fs.readFileSync(file, "utf8");
      if (source.includes(MARKER)) return modConfig;
      if (!source.includes(ANCHOR)) {
        throw new Error(
          `withForkBackgroundStart: ${file} no longer sets reactNativeFactory as expected; update the plugin.`,
        );
      }
      fs.writeFileSync(file, source.replace(ANCHOR, ADDITION));
      return modConfig;
    },
  ]);
};
