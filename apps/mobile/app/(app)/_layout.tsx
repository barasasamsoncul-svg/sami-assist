import { Stack } from "expo-router";
import { View } from "react-native";

import CustomerFooter from "../../components/navigation/CustomerFooter";
import { useSaMiTheme } from "@/theme";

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
    </View>
  );
}