import { Pressable, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import {
  router,
  useGlobalSearchParams,
  usePathname,
} from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import {
  setCustomerCallMiniPlayer,
  useCustomerCallMiniPlayer,
} from "@/features/errands/customer-call-mini-player-state";

export default function CustomerCallMiniPlayer() {
  const player = useCustomerCallMiniPlayer();
  const insets = useSafeAreaInsets();
  const pathname = usePathname();
  const params = useGlobalSearchParams<{ id?: string | string[] }>();
  const routeErrandId = Array.isArray(params.id)
    ? params.id[0] ?? ""
    : params.id ?? "";

  const isActiveErrandScreen = Boolean(
    player &&
      routeErrandId === player.errandId &&
      (
        pathname === `/errand/${player.errandId}/tracking` ||
        pathname === `/errand/${player.errandId}/messages`
      ),
  );

  if (!player?.minimized || !isActiveErrandScreen) return null;

  const openCall = () => {
    setCustomerCallMiniPlayer({ ...player, minimized: false });
    router.navigate({
      pathname: "/(app)/errand/[id]/runner-call",
      params: {
        id: player.errandId,
        ...(player.callId ? { callId: player.callId } : {}),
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
            {player.runnerName || "SaMi voice call"}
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
