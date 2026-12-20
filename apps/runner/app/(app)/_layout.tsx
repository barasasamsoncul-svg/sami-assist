import { Stack } from "expo-router";
import RunnerIncomingVoiceCallListener from "@/features/runner-voice-calls/RunnerIncomingVoiceCallListener";
import { useRunnerTheme } from "@/theme";

export default function RunnerAppLayout() {
  const { colors } = useRunnerTheme();

return (
  <>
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
      <Stack.Screen
        name="index"
        activityEnabled={false}
      />
    </Stack>

    <RunnerIncomingVoiceCallListener />
  </>
);
}