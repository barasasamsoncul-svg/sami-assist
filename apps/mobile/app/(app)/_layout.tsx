import { Stack, router } from "expo-router";
import { useEffect } from "react";
import { View } from "react-native";

import CustomerFooter from "../../components/navigation/CustomerFooter";
import { useSaMiTheme } from "@/theme";
import CustomerPushNotificationRegistration
  from "@/features/notifications/CustomerPushNotificationRegistration";
  import CustomerNotificationNavigation
  from "@/features/notifications/CustomerNotificationNavigation";
import CustomerCallMiniPlayer from "@/features/errands/CustomerCallMiniPlayer";
import CustomerIncomingVoiceCallListener from "@/features/errands/CustomerIncomingVoiceCallListener";
import CustomerVoipCallBridge from "@/features/notifications/CustomerVoipCallBridge";

export default function CustomerAppLayout() {
  const { colors } = useSaMiTheme();
  useEffect(() => {
  router.prefetch("/(app)/errands");
}, []);

  return (
    <View
      style={{
        flex: 1,
        backgroundColor: colors.surface,
      }}
    >
      <Stack
        screenOptions={{
          headerShown: false,
          contentStyle: {
            backgroundColor: colors.surface,
          },
          animation: "slide_from_right",
        }}
      >
        <Stack.Screen name="errand/[id]/runner-call" activityEnabled={false} options={{
          presentation: "transparentModal", animation: "fade",
          contentStyle: { backgroundColor: "transparent" }, gestureEnabled: false,
        }} />
        <Stack.Screen
          name="errand/[id]/messages"
          options={{ gestureEnabled: false }}
        />
        <Stack.Screen
          name="errand/[id]/completion-payment"
          options={{ gestureEnabled: false }}
        />
        <Stack.Screen
          name="errand/[id]/rating"
          options={{ gestureEnabled: false }}
        />
      </Stack>

      <CustomerFooter />
      <CustomerPushNotificationRegistration />
      <CustomerNotificationNavigation />
      <CustomerIncomingVoiceCallListener />
      <CustomerVoipCallBridge />
      <CustomerCallMiniPlayer />
    </View>
  );
}