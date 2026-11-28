
import { useCallback, useRef } from "react";
import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { StyleSheet, View } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import * as SplashScreen from "expo-splash-screen";

import "@/location/runner-location-service";
import { RunnerThemeProvider, useRunnerTheme } from "@/theme";

void SplashScreen.preventAutoHideAsync();

/**
 * The single application-level status-bar controller.
 *
 * SDK 58 / React Native 0.88 no longer accepts the native
 * StatusBar backgroundColor or translucent props.
 *
 * The active theme colour is painted by the root View,
 * which also sits behind the edge-to-edge system status bar.
 */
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

  const statusBarStyle = mode === "dark" ? "light" : "dark";

  return (
    <View
      style={[
        styles.root,
        { backgroundColor: colors.paper },
      ]}
      onLayout={handleRootLayout}
    >
      <StatusBar
        hidden={false}
        style={statusBarStyle}
        animated={false}
      />

      <Stack
        screenOptions={{
          headerShown: false,
          contentStyle: {
            backgroundColor: colors.paper,
          },
          animation: "none",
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
