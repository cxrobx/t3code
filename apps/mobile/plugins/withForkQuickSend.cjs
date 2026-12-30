"use strict";

// CX fork (applied by fork.config.ts): "Quick Send" in the share sheet's action row, next to Copy. It is
// an action extension with no interface (com.apple.services), so it needs a target of its own.

const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { withDangerousMod, withXcodeProject } = require("expo/config-plugins");

const TARGET = "CXQuickSend";
const SOURCES = ["CXQuickSend.swift", "CXShareInbox.swift"];

function infoPlist(inbox) {
  const url = new URL(inbox);
  return {
    CFBundleDevelopmentRegion: "$(DEVELOPMENT_LANGUAGE)",
    CFBundleDisplayName: "Quick Send",
    CFBundleExecutable: "$(EXECUTABLE_NAME)",
    CFBundleIdentifier: "$(PRODUCT_BUNDLE_IDENTIFIER)",
    CFBundleInfoDictionaryVersion: "6.0",
    CFBundleName: "$(PRODUCT_NAME)",
    CFBundlePackageType: "XPC!",
    CFBundleShortVersionString: "$(MARKETING_VERSION)",
    CFBundleVersion: "$(CURRENT_PROJECT_VERSION)",
    // The share sheet draws an action's icon from this SF Symbol.
    CFBundleIcons: { CFBundlePrimaryIcon: { CFBundleSymbolName: "paperplane" } },
    CXInboxURL: inbox,
    ...(url.protocol === "http:"
      ? {
          NSAppTransportSecurity: {
            NSExceptionDomains: { [url.hostname]: { NSExceptionAllowsInsecureHTTPLoads: true } },
          },
        }
      : {}),
    NSExtension: {
      NSExtensionAttributes: {
        // Only what T3 Inbox takes, so it isn't offered for a video or a PDF.
        NSExtensionActivationRule: {
          NSExtensionActivationSupportsText: true,
          NSExtensionActivationSupportsWebURLWithMaxCount: 1,
          NSExtensionActivationSupportsImageWithMaxCount: 8,
        },
      },
      NSExtensionPointIdentifier: "com.apple.services",
      NSExtensionPrincipalClass: "CXQuickSendHandler",
    },
  };
}

function withFiles(config, inbox) {
  return withDangerousMod(config, [
    "ios",
    (cfg) => {
      const dir = path.join(cfg.modRequest.platformProjectRoot, TARGET);
      fs.mkdirSync(dir, { recursive: true });
      for (const file of SOURCES) {
        fs.copyFileSync(path.join(__dirname, "fork", file), path.join(dir, file));
      }
      // plutil, not a plist library: the app doesn't depend on one, and prebuild runs on a Mac.
      execFileSync(
        "/usr/bin/plutil",
        ["-convert", "xml1", "-o", path.join(dir, `${TARGET}-Info.plist`), "-"],
        { input: JSON.stringify(infoPlist(inbox)) },
      );
      return cfg;
    },
  ]);
}

function withTarget(config) {
  return withXcodeProject(config, (cfg) => {
    const project = cfg.modResults;
    if (project.pbxTargetByName(TARGET)) return cfg;
    const app = project.getFirstTarget().firstTarget;
    const lists = project.pbxXCConfigurationList();
    const configurations = project.pbxXCBuildConfigurationSection();
    const appSettings =
      configurations[lists[app.buildConfigurationList].buildConfigurations[0].value].buildSettings;

    const bundleId = `${cfg.ios.bundleIdentifier}.quicksend`;
    const target = project.addTarget(TARGET, "app_extension", TARGET, bundleId);
    const group = project.addPbxGroup([...SOURCES, `${TARGET}-Info.plist`], TARGET, TARGET);
    project.addToPbxGroup(group.uuid, project.getFirstProject().firstProject.mainGroup);
    project.addBuildPhase(SOURCES, "PBXSourcesBuildPhase", "Sources", target.uuid);
    project.addBuildPhase([], "PBXFrameworksBuildPhase", "Frameworks", target.uuid);

    for (const { value } of lists[target.pbxNativeTarget.buildConfigurationList]
      .buildConfigurations) {
      Object.assign(configurations[value].buildSettings, {
        CODE_SIGN_STYLE: "Automatic",
        CURRENT_PROJECT_VERSION: `"${cfg.ios.buildNumber ?? "1"}"`,
        GENERATE_INFOPLIST_FILE: "NO",
        IPHONEOS_DEPLOYMENT_TARGET: appSettings.IPHONEOS_DEPLOYMENT_TARGET,
        MARKETING_VERSION: `"${cfg.version ?? "1.0"}"`,
        PRODUCT_BUNDLE_IDENTIFIER: `"${bundleId}"`,
        SWIFT_VERSION: "5.0",
        TARGETED_DEVICE_FAMILY: '"1,2"',
      });
    }
    return cfg;
  });
}

module.exports = (config) => {
  const inbox = config.extra?.cxInboxUrl;
  if (typeof inbox !== "string" || inbox.length === 0) return config;
  return withTarget(withFiles(config, inbox));
};
