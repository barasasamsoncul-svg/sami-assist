
import type { ConfigContext, ExpoConfig } from "expo/config";

const RUNNER_EAS_PROJECT_ID =
  "8fcd647e-3514-4436-b1ce-c1b417f6c1d3";

const RUNNER_PRODUCTION_CHANNEL = "runner-production";

export default ({ config }: ConfigContext): ExpoConfig => {
  const configuredProjectId = process.env.EXPO_PROJECT_ID?.trim();
  const easBuildProjectId = process.env.EAS_BUILD_PROJECT_ID?.trim();

  if (
    configuredProjectId &&
    configuredProjectId !== RUNNER_EAS_PROJECT_ID
  ) {
    throw new Error(
      "SaMi Runner cannot use a different Expo project ID.",
    );
  }

  if (
    easBuildProjectId &&
    easBuildProjectId !== RUNNER_EAS_PROJECT_ID
  ) {
    throw new Error(
      "SaMi Runner EAS build is running under an unexpected Expo project.",
    );
  }

  const buildProfile = process.env.EAS_BUILD_PROFILE?.trim();
  const configuredChannel =
    process.env.EXPO_UPDATE_CHANNEL?.trim();

  if (
    buildProfile === "production" &&
    configuredChannel &&
    configuredChannel !== RUNNER_PRODUCTION_CHANNEL
  ) {
    throw new Error(
      "SaMi Runner production builds must use runner-production.",
    );
  }

  const plugins: NonNullable<ExpoConfig["plugins"]> = [
    ...(config.plugins ?? []),
  ];

  // Register expo-image without duplicate plugin entries.
  const expoImagePluginIndex = plugins.findIndex((plugin) =>
    Array.isArray(plugin)
      ? plugin[0] === "expo-image"
      : plugin === "expo-image",
  );

  if (expoImagePluginIndex === -1) {
    plugins.push("expo-image");
  }

  // Ensure the transparent, visible status-bar configuration is present.
  const expoStatusBarPluginIndex = plugins.findIndex((plugin) =>
    Array.isArray(plugin)
      ? plugin[0] === "expo-status-bar"
      : plugin === "expo-status-bar",
  );

  const expoStatusBarPlugin: [
    string,
    Record<string, boolean | string>,
  ] = [
    "expo-status-bar",
    {
      hidden: false,
      style: "dark",
    },
  ];

  if (expoStatusBarPluginIndex >= 0) {
    plugins[expoStatusBarPluginIndex] = expoStatusBarPlugin;
  } else {
    plugins.push(expoStatusBarPlugin);
  }

    // Register expo-sensors without duplicate plugin entries.
  const expoSensorsPluginIndex = plugins.findIndex((plugin) =>
    Array.isArray(plugin)
      ? plugin[0] === "expo-sensors"
      : plugin === "expo-sensors",
  );

  const expoSensorsPlugin: [
    string,
    Record<string, string>,
  ] = [
    "expo-sensors",
    {
      motionPermission:
        "Allow SaMi Runner to use device motion to improve navigation smoothness.",
    },
  ];

  if (expoSensorsPluginIndex >= 0) {
    plugins[expoSensorsPluginIndex] = expoSensorsPlugin;
  } else {
    plugins.push(expoSensorsPlugin);
  }
  // Google Maps is used only for the idle / online-waiting dashboard map.
  // API credentials remain in EAS Environment Variables.
  const googleMapsAndroidApiKey =
    process.env.EXPO_PUBLIC_GOOGLE_MAPS_API_KEY?.trim() ||
    process.env.EXPO_PUBLIC_GOOGLE_MAPS_ANDROID_API_KEY?.trim() ||
    process.env.GOOGLE_MAPS_ANDROID_API_KEY?.trim() ||
    process.env.GOOGLE_MAPS_API_KEY?.trim() ||
    process.env.EXPO_PUBLIC_MAPS_API_KEY?.trim() ||
    process.env.MAPS_API_KEY?.trim() ||
    config.android?.config?.googleMaps?.apiKey?.trim();

  // Keep the optional iOS Google Maps key in the environment.
  const googleMapsIosApiKey =
    process.env.GOOGLE_MAPS_IOS_API_KEY?.trim() ||
    process.env.EXPO_PUBLIC_GOOGLE_MAPS_IOS_API_KEY?.trim();

  const mapboxPlugin = "./plugins/withSamiMapboxNative";

  if (!plugins.includes(mapboxPlugin)) {
    plugins.push(mapboxPlugin);
  }

  // Replace an existing react-native-maps plugin instead of duplicating it.
  const googleMapsPluginIndex = plugins.findIndex((plugin) =>
    Array.isArray(plugin)
      ? plugin[0] === "react-native-maps"
      : plugin === "react-native-maps",
  );

  const googleMapsPlugin: [
    string,
    Record<string, string>,
  ] = [
    "react-native-maps",
    {
      ...(googleMapsAndroidApiKey
        ? {
            androidGoogleMapsApiKey: googleMapsAndroidApiKey,
          }
        : {}),
      ...(googleMapsIosApiKey
        ? {
            iosGoogleMapsApiKey: googleMapsIosApiKey,
          }
        : {}),
    },
  ];

  if (googleMapsPluginIndex >= 0) {
    plugins[googleMapsPluginIndex] = googleMapsPlugin;
  } else {
    plugins.push(googleMapsPlugin);
  }

  if (process.env.EAS_BUILD_PROFILE && !googleMapsAndroidApiKey) {
    throw new Error(
      "SaMi Runner requires an Android Google Maps key for native EAS builds. Add the existing key to EAS as EXPO_PUBLIC_GOOGLE_MAPS_API_KEY, EXPO_PUBLIC_GOOGLE_MAPS_ANDROID_API_KEY, GOOGLE_MAPS_ANDROID_API_KEY, GOOGLE_MAPS_API_KEY, EXPO_PUBLIC_MAPS_API_KEY, or MAPS_API_KEY.",
    );
  }

  const android = {
    ...config.android,
    googleServicesFile: "./google-services.json",
    softwareKeyboardLayoutMode: "resize" as const,
  };

  const ios = {
    ...config.ios,
    deploymentTarget: config.ios?.deploymentTarget ?? "16.4",
  };

  // Preserve existing headers and add the production channel when supplied.
  const requestHeaders: Record<string, string> = {
    ...(config.updates?.requestHeaders ?? {}),
  };

  if (configuredChannel) {
    requestHeaders["expo-channel-name"] = configuredChannel;
  }

  return {
    ...config,

    name: "SaMi Runner",
    slug: "sami-runner",
    owner: config.owner ?? "sami-assist",

    plugins,
    android,
    ios,

    // Do not restore the deprecated opaque Android status-bar configuration.
    androidStatusBar: undefined,

    runtimeVersion: {
      policy: "fingerprint",
    },

    updates: {
      ...config.updates,
      url: `https://u.expo.dev/${RUNNER_EAS_PROJECT_ID}`,
      enabled: true,
      checkAutomatically: "ON_LOAD",
      fallbackToCacheTimeout: 0,
      requestHeaders,
    },

    extra: {
      ...config.extra,
      eas: {
        ...config.extra?.eas,
        projectId: RUNNER_EAS_PROJECT_ID,
      },
    },
  };
};
