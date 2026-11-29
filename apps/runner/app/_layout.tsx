
import { useCallback, useRef } from "react";
import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { StyleSheet, View } from "react-native";
import {
  SafeAreaProvider,
  useSafeAreaInsets,
} from "react-native-safe-area-context";
import * as SplashScreen from "expo-splash-screen";

import "@/location/runner-location-service";
import { RunnerThemeProvider, useRunnerTheme } from "@/theme";

void SplashScreen.preventAutoHideAsync();

function RunnerRootNavigator() {
  const { mode, colors } = useRunnerTheme();
  const insets = useSafeAreaInsets();

  const hasHiddenSplash = useRef(false);

  const handleRootLayout = useCallback(() => {
    if (hasHiddenSplash.current) {
      return;
    }

    hasHiddenSplash.current = true;
    void SplashScreen.hideAsync();
  }, []);

  // Dark icons on a light surface; white icons on a dark surface.
  const statusBarStyle = mode === "dark" ? "light" : "dark";

  // Reserve a solid surface behind the system status icons.
  // This is important on Android's enforced edge-to-edge layout.
  const statusBarHeight = Math.max(insets.top, 24);

  return (
    <View
      style={[
        styles.root,
        { backgroundColor: colors.paper },
      ]}
      onLayout={handleRootLayout}
    >
      <Stack
        screenOptions={{
          headerShown: false,
          animation: "none",
          contentStyle: {
            backgroundColor: colors.paper,
          },
          statusBarStyle,
          statusBarHidden: false,
        }}
      />

      {/* Central status-bar controller */}
      <StatusBar
        hidden={false}
        style={statusBarStyle}
        animated={false}
      />

      {/* Always paint the area behind system icons AFTER the Stack. */}
      <View
        pointerEvents="none"
        style={[
          styles.statusBarScrim,
          {
            height: statusBarHeight,
            backgroundColor: colors.paper,
          },
        ]}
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

  statusBarScrim: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    zIndex: 9999,
    elevation: 9999,
  },
});
