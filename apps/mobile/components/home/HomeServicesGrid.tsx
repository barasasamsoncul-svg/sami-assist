import { Image, Pressable, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";

export type HomeServiceId =
  | "shop_deliver"
  | "pickup_deliver";

type Props = {
  isDark: boolean;
  onSelect: (service: HomeServiceId) => void;
};

const services = [
  {
    id: "shop_deliver" as const,
    title: "Shop & Deliver",
    description:
      "Have a Runner shop for your items and deliver them to you.",
    image: require("../../assets/service-illustrations/groceries.png"),
    lightBackground: "#E9F3FF",
    darkBackground: "#172A43",
  },
  {
    id: "pickup_deliver" as const,
    title: "Pick Up & Deliver",
    description:
      "Have a Runner pick up an item from a location and deliver it to you.",
    image: require("../../assets/service-illustrations/pickup.png"),
    lightBackground: "#FFF4E4",
    darkBackground: "#302A25",
  },
];

export default function HomeServicesGrid({
  isDark,
  onSelect,
}: Props) {
  return (
    <View style={{ width: "100%", gap: 12 }}>
      {services.map((service) => (
        <Pressable
          key={service.id}
          accessibilityRole="button"
          accessibilityLabel={service.title}
          accessibilityHint={service.description}
          onPress={() => onSelect(service.id)}
          style={({ pressed }) => ({
            width: "100%",
            minHeight: 144,
            borderRadius: 22,
            paddingHorizontal: 14,
            paddingVertical: 12,
            flexDirection: "row",
            alignItems: "center",
            gap: 12,
            backgroundColor: isDark
              ? service.darkBackground
              : service.lightBackground,
            opacity: pressed ? 0.9 : 1,
            transform: [
              { scale: pressed ? 0.99 : 1 },
            ],
          })}
        >
          <Image
            source={service.image}
            resizeMode="contain"
            style={{
              width: 112,
              height: 112,
            }}
          />

          <View
            style={{
              flex: 1,
              minWidth: 0,
              justifyContent: "center",
              gap: 8,
            }}
          >
            <Text
              style={{
                color: isDark ? "#F4F7FF" : "#07162D",
                fontSize: 19,
                lineHeight: 24,
                fontWeight: "800",
                letterSpacing: -0.4,
              }}
            >
              {service.title}
            </Text>

            <Text
              style={{
                color: isDark ? "#D5E0EF" : "#17263B",
                fontSize: 14,
                lineHeight: 20,
                fontWeight: "500",
              }}
            >
              {service.description}
            </Text>
          </View>

          <Ionicons
            name="chevron-forward"
            size={25}
            color={isDark ? "#EAF2FF" : "#07162D"}
          />
        </Pressable>
      ))}
    </View>
  );
}