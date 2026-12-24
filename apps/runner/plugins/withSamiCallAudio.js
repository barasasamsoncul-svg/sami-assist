const fs = require("fs");
const path = require("path");
const {
  withDangerousMod,
  withXcodeProject,
} = require("@expo/config-plugins");

const SOUND_FILE = "incallmanager_ringback.mp3";
const SOUND_SOURCE = path.join(__dirname, "assets", SOUND_FILE);

function withSamiCallAudio(config) {
  config = withDangerousMod(config, [
    "android",
    async (modConfig) => {
      const destination = path.join(
        modConfig.modRequest.platformProjectRoot,
        "app",
        "src",
        "main",
        "res",
        "raw",
        SOUND_FILE,
      );

      await fs.promises.mkdir(path.dirname(destination), {
        recursive: true,
      });
      await fs.promises.copyFile(SOUND_SOURCE, destination);
      return modConfig;
    },
  ]);

  config = withDangerousMod(config, [
    "ios",
    async (modConfig) => {
      const destination = path.join(
        modConfig.modRequest.platformProjectRoot,
        SOUND_FILE,
      );

      await fs.promises.copyFile(SOUND_SOURCE, destination);
      return modConfig;
    },
  ]);

  config = withXcodeProject(config, (modConfig) => {
    const project = modConfig.modResults;
    const target = project.getFirstTarget();

    if (!project.hasFile(SOUND_FILE)) {
      project.addResourceFile(SOUND_FILE, {
        target: target.uuid,
      });
    }

    return modConfig;
  });

  return config;
}

module.exports = withSamiCallAudio;
