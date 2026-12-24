import { Stack } from "expo-router";
import { View } from "react-native";
import { useRunnerTheme } from "@/theme";
import RunnerPushNotificationRegistration
  from "@/features/notifications/RunnerPushNotificationRegistration";
  import RunnerNotificationNavigation
  from "@/features/notifications/RunnerNotificationNavigation";
import RunnerCallMiniPlayer from "@/features/runner-voice-calls/RunnerCallMiniPlayer";
import RunnerIncomingVoiceCallListener from "@/features/runner-voice-calls/RunnerIncomingVoiceCallListener";
import RunnerVoipCallBridge from "@/features/notifications/RunnerVoipCallBridge";

export default function RunnerAppLayout() {
  const { colors } = useRunnerTheme();

return (
  <View style={{flex:1,backgroundColor:colors.paper}}>
    <Stack
      activityEnabled
      screenOptions={{
        headerShown: false,
        animation: "fade",
        animationDuration: 220,
        contentStyle: {
          backgroundColor: colors.paper,
        },
      }}
    >
      <Stack.Screen name="errand/[id]/voice-call" activityEnabled={false} options={{
        presentation:"transparentModal", animation:"fade",
        contentStyle:{backgroundColor:"transparent"}, gestureEnabled:false,
      }}/>
      <Stack.Screen
        name="index"
        activityEnabled={false}
      />
    </Stack>

    <RunnerPushNotificationRegistration />
    <RunnerNotificationNavigation />
    <RunnerIncomingVoiceCallListener />
    <RunnerVoipCallBridge />
    <RunnerCallMiniPlayer />
  </View>
);
}