
import type { ConfigContext, ExpoConfig } from "expo/config";

export default ({ config }: ConfigContext): ExpoConfig => {
  const projectId =
    process.env.EXPO_PROJECT_ID?.trim() || config.extra?.eas?.projectId;

  // Keep the restricted key in the EAS production environment; never commit it.
  // Google Maps embeds this key in the APK, so its Android package/certificate restrictions are required.
  const googleMapsApiKey = process.env.GOOGLE_MAPS_API_KEY?.trim();

  const android = {
    ...config.android,
    googleServicesFile: "./google-services.json",
    ...(googleMapsApiKey
      ? {
          config: {
            ...config.android?.config,
            googleMaps: {
              ...config.android?.config?.googleMaps,
              apiKey: googleMapsApiKey,
            },
          },
        }
      : {}),
  };

  const updateUrl =
    process.env.EXPO_UPDATE_URL?.trim() ||
    config.updates?.url ||
    (projectId ? `https://u.expo.dev/${projectId}` : undefined);

  const updateChannel =
    process.env.EXPO_UPDATE_CHANNEL?.trim() ||
    config.updates?.requestHeaders?.["expo-channel-name"] ||
    "production";

  // Preserve existing plugins and inject the Google Maps API key.
  const plugins = (config.plugins ?? []).map((plugin) => {
    const entry = Array.isArray(plugin) ? plugin : [plugin, {}];

    if (entry[0] !== "react-native-maps") {
      return plugin;
    }

    return [
      "react-native-maps",
      {
        ...(typeof entry[1] === "object" && entry[1] !== null
          ? entry[1]
          : {}),
        ...(googleMapsApiKey
          ? { androidGoogleMapsApiKey: googleMapsApiKey }
          : {}),
      },
    ] as [string, Record<string, unknown>];
  });

    // Register Expo Image without duplicating an existing plugin entry.
  const hasExpoImagePlugin = plugins.some((plugin) => {
    const entry = Array.isArray(plugin) ? plugin : [plugin, {}];
    return entry[0] === "expo-image";
  });

  if (!hasExpoImagePlugin) {
    plugins.push("expo-image");
  }
  
  // Register Expo Sharing without duplicating an existing plugin entry.
  const hasSharingPlugin = plugins.some((plugin) => {
    const entry = Array.isArray(plugin) ? plugin : [plugin, {}];
    return entry[0] === "expo-sharing";
  });

  if (!hasSharingPlugin) {
    plugins.push("expo-sharing");
  }

  const requestHeaders = {
    ...config.updates?.requestHeaders,
    "expo-channel-name": updateChannel,
  };

  const updates = updateUrl
    ? {
        ...config.updates,
        url: updateUrl,
        enabled: true,
        checkAutomatically: "ON_LOAD" as const,
        fallbackToCacheTimeout: 0,
        requestHeaders,
      }
    : {
        ...config.updates,
        enabled: false,
        requestHeaders,
      };

  const extra = projectId
    ? {
        ...config.extra,
        eas: {
          ...config.extra?.eas,
          projectId,
        },
      }
    : config.extra;

  // Production APKs and OTA updates must derive the same native runtime fingerprint.
  // Never pin production OTA publishing to a historical, one-off runtime hash.
  const runtimeVersion = { policy: "fingerprint" } as const;

  return {
    ...config,
    android,
    plugins,
    name: config.name ?? "SaMi",
    slug: config.slug ?? "sami-mobile",
    extra,
    updates,
    runtimeVersion,
  };
};
