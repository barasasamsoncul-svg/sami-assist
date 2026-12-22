import { Stack } from "expo-router";
import { View } from "react-native";

import CustomerFooter from "../../components/navigation/CustomerFooter";
import CustomerIncomingVoiceCallListener from "@/features/errands/CustomerIncomingVoiceCallListener";
import { useSaMiTheme } from "@/theme";
import CustomerPushNotificationRegistration
  from "@/features/notifications/CustomerPushNotificationRegistration";
  import CustomerNotificationNavigation
  from "@/features/notifications/CustomerNotificationNavigation";

export default function CustomerAppLayout() {
  const { colors } = useSaMiTheme();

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
      />

      <CustomerFooter />
            <CustomerIncomingVoiceCallListener />
            <CustomerPushNotificationRegistration />
            <CustomerNotificationNavigation />
    </View>
  );
}