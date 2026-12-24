
import { useCallback, useRef } from "react";
import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { StyleSheet, View } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import * as SplashScreen from "expo-splash-screen";

import "@/features/notifications/RunnerCallNotificationTask";
import "@/location/runner-location-service";
import { RunnerThemeProvider, useRunnerTheme } from "@/theme";

void SplashScreen.preventAutoHideAsync();

function RunnerRootNavigator() {
  const { mode, colors } = useRunnerTheme();

  const hasHiddenSplash = useRef(false);

  const handleRootLayout = useCallback(() => {
    if (hasHiddenSplash.current) {
      return;
    }

    hasHiddenSplash.current = true;
    void SplashScreen.hideAsync();
  }, []);

  // The system icons follow the selected SaMi Runner theme.
  const statusBarStyle = mode === "dark" ? "light" : "dark";

  return (
    <View
      style={[
        styles.root,
        {
          backgroundColor: colors.paper,
        },
      ]}
      onLayout={handleRootLayout}
    >
      {/* Keep Android's status bar visible and control icon contrast only. */}
      <StatusBar
        hidden={false}
        style={statusBarStyle}
        animated={false}
      />

      <Stack
        screenOptions={{
          headerShown: false,
          animation: "none",

          contentStyle: {
            backgroundColor: colors.paper,
          },

          // Apply the same status-bar visibility and icon contrast to
          // every route unless a screen deliberately needs another style.
          statusBarStyle,
          statusBarHidden: false,
        }}
      />
    </View>
  );
}

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <RunnerThemeProvider>
        <RunnerRootNavigator />
      </RunnerThemeProvider>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
});
