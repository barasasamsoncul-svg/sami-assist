import { useCallback, useState } from "react";
import {
  router,
  useFocusEffect,
  useLocalSearchParams,
} from "expo-router";

import { useLiveLocation } from "@/hooks/useLiveLocation";
import {
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from "react-native";

import { Ionicons } from "@expo/vector-icons";
import { SafeAreaView } from "react-native-safe-area-context";

import { useSaMiTheme } from "@/theme";

type PickupMode = "send" | "receive";

type PickupField = {
  key: string;
  label: string;
  placeholder: string;
  multiline?: boolean;
  keyboardType?: "default" | "phone-pad";
};

const PICKUP_CONFIG: Record<
  PickupMode,
  {
    title: string;
    subtitle: string;
    icon: string;
    description: string;
    fields: PickupField[];
  }
> = {
  send: {
    title: "Send an item",
    subtitle:
      "Have a Runner collect your item and deliver it to someone.",
    icon: "paper-plane-outline",
    description:
      "Your location will be the pickup point. The recipient's address will be the delivery point.",
    fields: [
      {
        key: "item",
        label: "What are you sending?",
        placeholder: "Describe the parcel or item",
        multiline: true,
      },
      {
        key: "recipient",
        label: "Recipient's full name",
        placeholder: "Who should receive the item?",
      },
      {
        key: "recipientPhone",
        label: "Recipient's phone number",
        placeholder: "Recipient's contact number",
        keyboardType: "phone-pad",
      },
      {
        key: "handling",
        label: "Handling instructions",
        placeholder: "e.g. fragile, call before delivery",
        multiline: true,
      },
    ],
  },

  receive: {
    title: "Receive an item",
    subtitle:
      "Have a Runner collect an item from someone and deliver it to you.",
    icon: "cube-outline",
    description:
      "The sender's location will be the pickup point. Your address will be the delivery point.",
    fields: [
      {
        key: "item",
        label: "What are you expecting to receive?",
        placeholder: "Describe the parcel or item",
        multiline: true,
      },
      {
        key: "sender",
        label: "Sender's name or business",
        placeholder: "Who is sending the item?",
      },
      {
        key: "senderPhone",
        label: "Sender's phone number",
        placeholder: "Sender's contact number",
        keyboardType: "phone-pad",
      },
      {
        key: "reference",
        label: "Collection reference",
        placeholder: "Order number or collection reference",
      },
      {
        key: "handling",
        label: "Handling instructions",
        placeholder: "Any special collection instructions",
        multiline: true,
      },
    ],
  },
};

export default function PickupDeliveryIntakeScreen({
  mode,
}: {
  mode: PickupMode;
}) {
  const { colors, common } = useSaMiTheme();

  const config = PICKUP_CONFIG[mode];

  const [values, setValues] = useState<
    Record<string, string>
  >({});
const routeParams = useLocalSearchParams<{
  pickupLat?: string;
  pickupLng?: string;
  pickupLabel?: string;
  deliveryLat?: string;
  deliveryLng?: string;
  deliveryLabel?: string;
  currentLocationSlot?: string;
  transportType?: string;
}>();

const currentLocationSlot =
  routeParams.currentLocationSlot === "pickup" ||
  routeParams.currentLocationSlot === "destination"
    ? routeParams.currentLocationSlot
    : null;

const [screenActive, setScreenActive] = useState(true);
const [continuing, setContinuing] = useState(false);

useFocusEffect(
  useCallback(() => {
    setScreenActive(true);
    return () => setScreenActive(false);
  }, []),
);

const liveLocation = useLiveLocation(
  screenActive && currentLocationSlot !== null,
);
  const [error, setError] = useState("");

async function continueToLocations() {
  if (continuing) return;

  setError("");

  const item = values.item?.trim() || "";

  const contactName =
    values[mode === "send" ? "recipient" : "sender"]?.trim() || "";

  const contactPhone =
    values[
      mode === "send" ? "recipientPhone" : "senderPhone"
    ]?.trim() || "";

  if (item.length < 5) {
    setError("Please describe the item you want to send or receive.");
    return;
  }

  if (!contactName || !contactPhone) {
    setError(
      mode === "send"
        ? "Enter the recipient's name and phone number."
        : "Enter the sender's name and phone number.",
    );
    return;
  }

  const description = [
    `Request type: ${mode === "send" ? "Send" : "Receive"}`,
    ...config.fields
      .map((field) => {
        const value = values[field.key]?.trim();
        return value ? `${field.label}: ${value}` : "";
      })
      .filter(Boolean),
  ].join("\n");

  const title = (
    `${config.title} — ${item.replace(/\s+/g, " ")}`
  ).slice(0, 100);

  setContinuing(true);

  try {
const params: Record<string, string> = {
  category: "pickup_delivery",
  transportType: routeParams.transportType || "",
  title,
  description,

      pickupLat: routeParams.pickupLat || "",
      pickupLng: routeParams.pickupLng || "",
      pickupLabel: routeParams.pickupLabel || "",

      deliveryLat: routeParams.deliveryLat || "",
      deliveryLng: routeParams.deliveryLng || "",
      deliveryLabel: routeParams.deliveryLabel || "",

      currentLocationSlot: currentLocationSlot || "",
    };

    // Refresh the current position immediately before handing
    // the customer to the request form.
    if (currentLocationSlot) {
      const latest = await liveLocation.refresh();

      if (currentLocationSlot === "pickup") {
        params.pickupLat = String(latest.point.lat);
        params.pickupLng = String(latest.point.lng);
        params.pickupLabel = latest.label;
      } else {
        params.deliveryLat = String(latest.point.lat);
        params.deliveryLng = String(latest.point.lng);
        params.deliveryLabel = latest.label;
      }
    }

    router.push({
      pathname: "/(app)/request",
      params,
    });
  } catch (cause) {
    setError(
      cause instanceof Error
        ? cause.message
        : "Could not verify your latest location.",
    );
  } finally {
    setContinuing(false);
  }
}

  return (
    <SafeAreaView style={common.screen}>
      <ScrollView
        contentContainerStyle={[
          common.content,
          { paddingTop: 12 },
        ]}
        keyboardShouldPersistTaps="handled"
      >
        {/* Header */}
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 12,
          }}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Go back"
            onPress={() => router.back()}
            style={{
              width: 42,
              height: 42,
              borderRadius: 14,
              backgroundColor: colors.white,
              alignItems: "center",
              justifyContent: "center",
              borderWidth: 1,
              borderColor: colors.border,
            }}
          >
            <Ionicons
              name="arrow-back"
              size={20}
              color={colors.navy}
            />
          </Pressable>

          <View style={{ flex: 1, gap: 3 }}>
            <Text style={common.eyebrow}>
              PICK UP & DELIVER
            </Text>

            <Text style={common.title}>
              {config.title}
            </Text>
          </View>
        </View>

        {/* Introduction */}
        <View
          style={{
            backgroundColor: colors.navy,
            borderRadius: 23,
            padding: 20,
            gap: 10,
          }}
        >
          <View
            style={{
              width: 48,
              height: 48,
              borderRadius: 16,
              backgroundColor: colors.white,
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <Ionicons
              name={config.icon as never}
              size={25}
              color={colors.blue}
            />
          </View>

          <Text
            style={{
              color: colors.white,
              fontSize: 21,
              lineHeight: 28,
              fontWeight: "900",
            }}
          >
            {config.title}, made easier.
          </Text>

          <Text
            style={{
              color: "#DCE8FA",
              fontSize: 13,
              lineHeight: 20,
            }}
          >
            {config.subtitle}
          </Text>
        </View>

        {/* Collection details */}
        <View style={common.card}>
          <Text
            style={{
              color: colors.navy,
              fontSize: 18,
              fontWeight: "900",
            }}
          >
            Item and contact details
          </Text>

          {config.fields.map((field) => (
            <View
              key={field.key}
              style={{ gap: 7 }}
            >
              <Text style={common.label}>
                {field.label}
              </Text>

              <TextInput
                value={values[field.key] || ""}
                onChangeText={(value) =>
                  setValues((current) => ({
                    ...current,
                    [field.key]: value,
                  }))
                }
                placeholder={field.placeholder}
                placeholderTextColor={colors.muted}
                keyboardType={
                  field.keyboardType || "default"
                }
                multiline={field.multiline}
                textAlignVertical={
                  field.multiline ? "top" : "center"
                }
                style={[
                  common.input,
                  field.multiline && {
                    minHeight: 112,
                    paddingTop: 14,
                  },
                ]}
              />
            </View>
          ))}
        </View>

        {/* Route information */}
        <View
          style={{
            backgroundColor: colors.blueSoft,
            borderRadius: 16,
            padding: 15,
            flexDirection: "row",
            gap: 10,
            alignItems: "flex-start",
          }}
        >
          <Ionicons
            name="information-circle-outline"
            size={21}
            color={colors.blue}
          />

          <Text
            style={{
              flex: 1,
              color: colors.navy,
              fontSize: 12,
              lineHeight: 19,
            }}
          >
            {config.description}
          </Text>
        </View>

        {error ? (
          <Text
            accessibilityRole="alert"
            style={common.error}
          >
            {error}
          </Text>
        ) : null}

        {/* Continue */}
        <Pressable
          accessibilityRole="button"
          onPress={continueToLocations}
          style={common.primaryButton}
        >
          <Text style={common.primaryButtonText}>
            Continue to request
          </Text>
        </Pressable>

<Text style={{
  color: colors.muted,
  fontSize: 11,
  lineHeight: 16,
  textAlign: "center",
}}>
  Your route is set. Next, review the request details and service fee before posting.
</Text>
      </ScrollView>
    </SafeAreaView>
  );
}