const {
  withInfoPlist,
  withEntitlementsPlist,
  withAndroidManifest,
} = require("@expo/config-plugins");

function withSamiVoip(config) {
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

  config = withInfoPlist(config, (modConfig) => {
    const modes = Array.isArray(modConfig.modResults.UIBackgroundModes)
      ? modConfig.modResults.UIBackgroundModes
      : [];

    modConfig.modResults.UIBackgroundModes = Array.from(
      new Set([...modes, "voip", "audio"]),
    );
    modConfig.modResults.SAMI_APNS_ENVIRONMENT = environment;
    return modConfig;
  });

  config = withEntitlementsPlist(config, (modConfig) => {
    modConfig.modResults["aps-environment"] =
      environment === "sandbox" ? "development" : "production";
    return modConfig;
  });

  config = withAndroidManifest(config, (modConfig) => {
    const manifest = modConfig.modResults.manifest;
    manifest.$ = manifest.$ || {};
    manifest.$["xmlns:tools"] = "http://schemas.android.com/tools";

    const permissions = manifest["uses-permission"] || [];
    for (const permission of [
      "android.permission.USE_FULL_SCREEN_INTENT",
      "android.permission.VIBRATE",
    ]) {
      if (!permissions.some((entry) => entry.$?.["android:name"] === permission)) {
        permissions.push({ $: { "android:name": permission } });
      }
    }
    manifest["uses-permission"] = permissions;

    const application = manifest.application?.[0];
    if (!application) {
      throw new Error("SaMi VoIP requires an Android application manifest.");
    }
    application.service = application.service || [];
    const expoMessagingService = "expo.modules.notifications.service.ExpoFirebaseMessagingService";
    if (!application.service.some((entry) =>
      entry.$?.["android:name"] === expoMessagingService &&
      entry.$?.["tools:node"] === "remove"
    )) {
      application.service.push({
        $: {
          "android:name": expoMessagingService,
          "tools:node": "remove",
        },
      });
    }
    return modConfig;
  });

  return config;
}

module.exports = withSamiVoip;
