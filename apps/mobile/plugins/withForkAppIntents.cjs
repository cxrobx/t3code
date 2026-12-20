const fs = require("node:fs");
const path = require("node:path");
const {
  IOSConfig,
  withDangerousMod,
  withInfoPlist,
  withXcodeProject,
} = require("expo/config-plugins");

// CX fork (applied by fork.config.ts): App Intents for Siri, Shortcuts and the Action button
// (plugins/fork/CXForkIntents.swift). They go in the app target itself, since Xcode only extracts App
// Intents metadata from an app or extension target, not from an Expo module's static library.
const SOURCE = path.join(__dirname, "fork", "CXForkIntents.swift");
const FILE = "CXForkIntents.swift";

function withInboxUrl(config) {
  return withInfoPlist(config, (cfg) => {
    const url = cfg.extra?.cxInboxUrl;
    if (typeof url === "string" && url.length > 0) cfg.modResults.CXInboxURL = url;
    return cfg;
  });
}

function withIntentsSource(config) {
  return withDangerousMod(config, [
    "ios",
    (cfg) => {
      const projectName = IOSConfig.XcodeUtils.getProjectName(cfg.modRequest.projectRoot);
      const target = path.join(cfg.modRequest.platformProjectRoot, projectName, FILE);
      fs.copyFileSync(SOURCE, target);
      return cfg;
    },
  ]);
}

function withIntentsInTarget(config) {
  return withXcodeProject(config, (cfg) => {
    const project = cfg.modResults;
    const projectName = IOSConfig.XcodeUtils.getProjectName(cfg.modRequest.projectRoot);
    const filepath = `${projectName}/${FILE}`;
    if (!project.hasFile(filepath)) {
      IOSConfig.XcodeUtils.addBuildSourceFileToGroup({
        filepath,
        groupName: projectName,
        project,
        targetUuid: IOSConfig.XcodeUtils.getApplicationNativeTarget({ project, projectName }).uuid,
      });
    }
    return cfg;
  });
}

module.exports = (config) => withIntentsInTarget(withIntentsSource(withInboxUrl(config)));
