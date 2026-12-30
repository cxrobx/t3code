"use strict";

// CX fork: CX Code's own share sheet (plugins/fork/CXShareBox.swift), appended to
// expo-sharing's copied view controller and made the principal class, so expo-sharing stays unpatched.
// fork.config.ts registers this before expo-sharing so it runs after the extension exists.

const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { withDangerousMod } = require("expo/config-plugins");

const TARGET = "expo-sharing-extension";
const MARKER = "// MARK: - CX fork share box";
const SOURCES = ["CXShareBox.swift", "CXShareInbox.swift"].map((file) =>
  path.join(__dirname, "fork", file),
);

module.exports = (config) =>
  withDangerousMod(config, [
    "ios",
    (cfg) => {
      const inbox = cfg.extra?.cxInboxUrl;
      if (typeof inbox !== "string" || inbox.length === 0) return cfg;
      const dir = path.join(cfg.modRequest.platformProjectRoot, TARGET);
      const swift = path.join(dir, "ShareIntoViewController.swift");
      const infoPath = path.join(dir, "Info.plist");
      if (!fs.existsSync(swift) || !fs.existsSync(infoPath)) {
        throw new Error(
          `${TARGET} was not generated. Register withForkShareBox before expo-sharing.`,
        );
      }
      const code = fs.readFileSync(swift, "utf8");
      if (!code.includes("class ShareIntoViewController")) {
        throw new Error("expo-sharing's ShareIntoViewController changed; update withForkShareBox.");
      }
      const template = code.includes(MARKER)
        ? code.slice(0, code.lastIndexOf("\n", code.indexOf(MARKER)))
        : code;
      fs.writeFileSync(
        swift,
        template + SOURCES.map((source) => fs.readFileSync(source, "utf8")).join(""),
      );

      // plutil, not a plist library: the app doesn't depend on one, and prebuild runs on a Mac.
      const set = (key, type, value) =>
        execFileSync("/usr/bin/plutil", ["-replace", key, type, value, infoPath]);
      set(
        "NSExtension.NSExtensionPrincipalClass",
        "-string",
        "$(PRODUCT_MODULE_NAME).CXShareBoxViewController",
      );
      set("CXInboxURL", "-string", inbox);
      set(
        "NSMicrophoneUsageDescription",
        "-string",
        "Allow CX Code to use your microphone to dictate what T3 should do with what you share.",
      );
      const url = new URL(inbox);
      if (url.protocol === "http:") {
        const exception = { [url.hostname]: { NSExceptionAllowsInsecureHTTPLoads: true } };
        set("NSAppTransportSecurity", "-json", JSON.stringify({ NSExceptionDomains: exception }));
      }
      return cfg;
    },
  ]);
