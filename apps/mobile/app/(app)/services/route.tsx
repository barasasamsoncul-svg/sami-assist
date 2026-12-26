import {
  Stack,
  useLocalSearchParams,
} from "expo-router";

import RouteSelectionScreen from "@/components/RouteSelectionScreen";

export default function PickupDeliveryRoute() {
  const { mode, category } = useLocalSearchParams<{
    mode?: string;
    category?: string;
  }>();

  return (
    <>
      <Stack.Screen
        options={{
         statusBarHidden: false,
        }}
      />

      <RouteSelectionScreen
        mode={mode === "receive" ? "receive" : "send"}
        serviceCategory={category === "shopping" ? "shopping" : "pickup_delivery"}
      />
    </>
  );
}