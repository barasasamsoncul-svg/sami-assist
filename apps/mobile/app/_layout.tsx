import "@/features/notifications/CustomerCallNotificationTask";

import { Stack } from "expo-router";
import { SafeAreaProvider } from "react-native-safe-area-context";
import * as SplashScreen from "expo-splash-screen";

import {
  SaMiThemeProvider,
  useSaMiTheme,
} from "@/theme";

void SplashScreen.preventAutoHideAsync().catch(
  () => undefined,
);

function ThemedRootStack() {
  const { colors } = useSaMiTheme();

  return (
    <Stack
      screenOptions={{
        headerShown: false,
        contentStyle: {
          backgroundColor: colors.surface,
        },
        animation: "fade",
      }}
    />
  );
}

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <SaMiThemeProvider>
      <ThemedRootStack />
      </SaMiThemeProvider>
    </SafeAreaProvider>
  );
}