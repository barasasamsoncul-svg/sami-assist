import { useLocalSearchParams } from "expo-router";
import RouteSelectionScreen from "@/components/RouteSelectionScreen";

export default function PickupDeliveryRoute() {
  const { mode } = useLocalSearchParams<{
    mode?: string;
  }>();

  return (
    <RouteSelectionScreen
      mode={mode === "receive" ? "receive" : "send"}
    />
  );
}