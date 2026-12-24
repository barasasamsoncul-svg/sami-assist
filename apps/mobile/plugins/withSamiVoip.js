const { withInfoPlist, withEntitlementsPlist } = require("@expo/config-plugins");

function withSamiVoip(config) {
  return withInfoPlist(config, (modConfig) => {
    const modes = Array.isArray(modConfig.modResults.UIBackgroundModes)
      ? modConfig.modResults.UIBackgroundModes
      : [];

    modConfig.modResults.UIBackgroundModes = Array.from(
      new Set([...modes, "voip", "audio"]),
    );

    const configured = process.env.SAMI_APNS_ENVIRONMENT?.trim();
    const profile = process.env.EAS_BUILD_PROFILE?.trim();
    const environment = configured || (
      profile === "production" ? "production" : "sandbox"
    );

    if (environment !== "sandbox" && environment !== "production") {
      throw new Error(
        "SAMI_APNS_ENVIRONMENT must be either sandbox or production.",
      );
    }

    modConfig.modResults.SAMI_APNS_ENVIRONMENT = environment;
    return modConfig;
  });

  config = withEntitlementsPlist(config, (modConfig) => {
    modConfig.modResults["aps-environment"] =
      environment === "sandbox" ? "development" : "production";
    return modConfig;
  });

  return config;
}

module.exports = withSamiVoip;
