import {
  Stack,
  useLocalSearchParams,
} from "expo-router";

import RouteSelectionScreen from "@/components/RouteSelectionScreen";

export default function PickupDeliveryRoute() {
  const { mode } = useLocalSearchParams<{
    mode?: string;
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
      />
    </>
  );
}