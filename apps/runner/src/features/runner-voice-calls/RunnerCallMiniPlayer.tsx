import { Pressable, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import {
  setRunnerCallMiniPlayer,
  useRunnerCallMiniPlayer,
} from "@/features/runner-voice-calls/runner-call-mini-player-state";

export default function RunnerCallMiniPlayer() {
  const player = useRunnerCallMiniPlayer();
  const insets = useSafeAreaInsets();

  if (!player?.minimized) return null;

  const openCall = () => {
    setRunnerCallMiniPlayer({ ...player, minimized: false });
    router.navigate({
      pathname: "/(app)/errand/[id]/voice-call",
      params: {
        id: player.jobId,
        ...(player.callId ? { callId: player.callId } : {}),
        customerName: player.customerName,
      },
    } as never);
  };

  return (
    <View
      pointerEvents="box-none"
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        top: 0,
        bottom: 0,
        zIndex: 1000,
        elevation: 30,
        justifyContent: "flex-start",
        paddingHorizontal: 12,
        paddingTop: Math.max(insets.top, 8) + 8,
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Return to voice call"
        onPress={openCall}
        style={{
          minHeight: 72,
          maxHeight: 84,
          borderRadius: 18,
          borderWidth: 1,
          borderColor: "#0D6B3D",
          backgroundColor: "#16824A",
          paddingHorizontal: 16,
          flexDirection: "row",
          alignItems: "center",
          gap: 12,
          shadowColor: "#000000",
          shadowOpacity: 0.18,
          shadowRadius: 12,
          shadowOffset: { width: 0, height: 5 },
        }}
      >
        <View
          style={{
            width: 42,
            height: 42,
            borderRadius: 21,
            backgroundColor: "rgba(255,255,255,0.18)",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Ionicons name="call" size={19} color="#FFFFFF" />
        </View>
        <View style={{ flex: 1, gap: 3 }}>
          <Text
            style={{ color: "#FFFFFF", fontSize: 14, fontWeight: "800" }}
            numberOfLines={1}
          >
            {player.customerName || "SaMi voice call"}
          </Text>
          <Text
            style={{
              color: "rgba(255,255,255,0.9)",
              fontSize: 12,
              fontWeight: "700",
            }}
            numberOfLines={1}
          >
            {player.duration
              ? `${player.status} · ${player.duration}`
              : player.status}
          </Text>
        </View>
        <Ionicons name="expand-outline" size={21} color="#FFFFFF" />
      </Pressable>
    </View>
  );
}
