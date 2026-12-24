import "@/features/notifications/CustomerCallNotificationTask";

import { Stack } from "expo-router";
import { SafeAreaProvider } from "react-native-safe-area-context";
import * as SplashScreen from "expo-splash-screen";

import { SaMiThemeProvider } from "@/theme";

void SplashScreen.preventAutoHideAsync().catch(
  () => undefined,
);

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <SaMiThemeProvider>
        <Stack
          screenOptions={{
            headerShown: false,
            contentStyle: {
              backgroundColor: "#000535",
            },
            animation: "fade",
          }}
        />
      </SaMiThemeProvider>
    </SafeAreaProvider>
  );
}