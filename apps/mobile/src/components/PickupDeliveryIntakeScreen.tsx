
import {
  useCallback,
  useEffect,
  useMemo,
  useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  Image,
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
  type ImageSourcePropType,
  } from "react-native";
import {
  router,
  useLocalSearchParams,
  useFocusEffect,
} from "expo-router";
import {
  SafeAreaView,
  useSafeAreaInsets,
} from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import * as Contacts from "expo-contacts/legacy";
import { StatusBar } from "expo-status-bar";

import {
  apiRequest,
  dispatchGet,
  dispatchPost,
} from "@/api";
import { useSaMiTheme } from "@/theme";
import {
  takePickupDeliveryRouteUpdate,
  type PickupDeliveryRouteUpdate,
} from "@/features/errands/pickup-delivery-route-draft";

type PickupMode = "send" | "receive" | "shop";
type TransportType = "bicycle" | "motorbike" | "vehicle";
type AccountMode = "personal" | "business";
type PaymentMethod = "cash" | "in_app";
type RouteStop = {
  label: string;
  latitude: number;
  longitude: number;
};

function parseRouteStopsParam(value?: string): RouteStop[] {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return parsed.slice(0, 5).flatMap((item) => {
      if (!item || typeof item !== "object") return [];
      const row = item as Record<string, unknown>;
      const label = typeof row.label === "string" ? row.label.trim() : "";
      const latitude = Number(row.latitude ?? row.lat);
      const longitude = Number(row.longitude ?? row.lng);
      if (
        !label ||
        !Number.isFinite(latitude) || latitude < -90 || latitude > 90 ||
        !Number.isFinite(longitude) || longitude < -180 || longitude > 180
      ) return [];
      return [{ label, latitude, longitude }];
    });
  } catch {
    return [];
  }
}

type ContactItem = {
  id: string;
  name?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  phoneNumbers?: Array<{
    number?: string | null;
  }> | null;
};

type CreatedErrandResponse = {
  errand: {
    id: string;
    public_code: string;
    service_fee_amount: number | string;
  };
  price: {
    serviceFee: number;
    transportFareAmount: number | null;
  };
  paymentNotice?: string;
};

type PaymentMethodsResponse = {
  paymentMethods?: {
    cash?: boolean;
    mpesaInApp?: boolean;
  };
};

type CurrentUserResponse = {
  user?: {
    phone?: string | null;
  };
};

const TRANSPORT_DETAILS: Record<
  TransportType,
  {
    title: string;
    image: ImageSourcePropType;
    requirements: string[];
  }
> = {
  bicycle: {
    title: "Bicycle",
    image: require("../../assets/transport/sami-bicycle-delivery.png"),
    requirements: [
      "Parcel must be compact and safe to carry on a bicycle.",
      "Contents must be securely packed.",
      "Items must remain within the safe carrying capacity.",
    ],
  },

  motorbike: {
    title: "Motorbike",
    image: require("../../assets/transport/sami-motorbike-delivery.png"),
    requirements: [
      "Parcel must fit securely in the delivery box or approved carrier.",
      "Contents must be properly sealed and protected.",
      "Items must remain within the safe carrying capacity.",
    ],
  },

  vehicle: {
    title: "Car",
    image: require("../../assets/transport/sami-car-delivery.png"),
    requirements: [
      "Parcel must fit securely in the available cargo space.",
      "Items must be packaged to prevent damage during transit.",
      "Oversized or unsafe loads cannot be accepted.",
    ],
  },
};

function normalizeKenyanPhone(value: string): string | null {
  const digits = value.replace(/\D/g, "");

  let nationalNumber = digits;

  if (digits.startsWith("254")) {
    nationalNumber = digits.slice(3);
  } else if (digits.startsWith("0")) {
    nationalNumber = digits.slice(1);
  }

  if (!/^[17]\d{8}$/.test(nationalNumber)) {
    return null;
  }

  return `+254${nationalNumber}`;
}

function toKenyanLocalNumber(value: string): string {
  const digits = value.replace(/\D/g, "");

  if (digits.startsWith("254")) {
    return digits.slice(3);
  }

  if (digits.startsWith("0")) {
    return digits.slice(1);
  }

  return digits.slice(-9);
}

function getContactName(contact: ContactItem): string {
  return (
    contact.name?.trim() ||
    [contact.firstName, contact.lastName]
      .filter(Boolean)
      .join(" ")
      .trim()
  );
}

function getContactPhone(contact: ContactItem): string {
  return (
    contact.phoneNumbers?.find(
      (item) => item.number?.trim(),
    )?.number?.trim() || ""
  );
}

function deriveServiceArea(...addresses: string[]): string {
  for (const address of addresses) {
    const parts = address
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean);

    if (!parts.length) continue;

    const last = parts[parts.length - 1];

    const area =
      last.toLowerCase() === "kenya" && parts.length > 1
        ? parts[parts.length - 2]
        : last;

    if (area.length >= 2) {
      return area.slice(0, 180);
    }
  }

  return "Nairobi";
}

function formatKes(value: number | null): string {
  if (value === null || !Number.isFinite(value)) {
    return "Calculated on submission";
  }

  return `KES ${Math.round(value).toLocaleString("en-KE")}`;
}

export default function PickupDeliveryIntakeScreen({
  mode,
}: {
  mode: PickupMode;
}) {
  const routeDraftMode = mode === "shop" ? "receive" : mode;
  const {
    colors,
    common,
    spacing,
    isDark,
    showOverlay,
    hideOverlay,
  } = useSaMiTheme();

  const insets = useSafeAreaInsets();

  const routeParams = useLocalSearchParams<{
    pickupLat?: string;
    pickupLng?: string;
    pickupLabel?: string;

    deliveryLat?: string;
    deliveryLng?: string;
    deliveryLabel?: string;

    transportType?: string;
    transportFareAmount?: string;
    routeDistanceKm?: string;
    routeDurationSeconds?: string;

    accountMode?: string;
    servicePaymentMethod?: string;
    routeStops?: string;
  }>();

  const [routeOverride, setRouteOverride] =
    useState<PickupDeliveryRouteUpdate | null>(null);

  useFocusEffect(
    useCallback(() => {
      const updatedRoute = takePickupDeliveryRouteUpdate(routeDraftMode);
      if (updatedRoute) setRouteOverride(updatedRoute);
    }, [routeDraftMode]),
  );

  const pickupLabel = routeOverride?.pickupLabel ?? routeParams.pickupLabel ?? "";
  const deliveryLabel = routeOverride?.deliveryLabel ?? routeParams.deliveryLabel ?? "";

  const pickupLatitude = Number(routeOverride?.pickupLat ?? routeParams.pickupLat);
  const pickupLongitude = Number(routeOverride?.pickupLng ?? routeParams.pickupLng);

  const deliveryLatitude = Number(routeOverride?.deliveryLat ?? routeParams.deliveryLat);
  const deliveryLongitude = Number(routeOverride?.deliveryLng ?? routeParams.deliveryLng);
  const routeStops = routeOverride?.routeStops ?? parseRouteStopsParam(routeParams.routeStops);

  const rawTransportType = routeOverride?.transportType ?? routeParams.transportType;
  const transportType: TransportType | null =
    rawTransportType === "bicycle" ||
    rawTransportType === "motorbike" ||
    rawTransportType === "vehicle"
      ? rawTransportType
      : null;

  const transport = transportType
    ? TRANSPORT_DETAILS[transportType]
    : null;

  const routeDistance = Number(routeOverride?.routeDistanceKm ?? routeParams.routeDistanceKm);
  const routeDurationSeconds = Number(
    routeOverride?.routeDurationSeconds ?? routeParams.routeDurationSeconds,
  );

  const routeDurationMinutes =
    Number.isFinite(routeDurationSeconds) &&
    routeDurationSeconds > 0
      ? Math.max(1, Math.round(routeDurationSeconds / 60))
      : null;

  const rawTransportFare = routeOverride?.transportFareAmount ?? routeParams.transportFareAmount;
  const transportEstimate =
    rawTransportFare &&
    Number.isFinite(Number(rawTransportFare))
      ? Number(rawTransportFare)
      : null;

  const contactRole =
    mode === "send" ? "Receiver" : mode === "shop" ? "Runner" : "Sender";

  const optionalMessageLabel =
    mode === "shop"
      ? "Instructions for your Runner (optional)"
      : mode === "send"
        ? "Message to receiver (optional)"
        : "Message to sender (optional)";

  // ---------------------------------------------------------
  // Customer-entered information
  // ---------------------------------------------------------

  const [contactName, setContactName] = useState("");
  const [contactPhone, setContactPhone] = useState("");
  const [shoppingList, setShoppingList] = useState("");
  const [preferredStore, setPreferredStore] = useState("");
  const [optionalMessage, setOptionalMessage] = useState("");

  const [accountMode, setAccountMode] =
    useState<AccountMode>(
      (routeOverride?.accountMode ?? routeParams.accountMode) === "business"
        ? "business"
        : "personal",
    );

  const [paymentMethod, setPaymentMethod] =
    useState<PaymentMethod>(
      (routeOverride?.servicePaymentMethod ?? routeParams.servicePaymentMethod) === "in_app"
        ? "in_app"
        : "cash",
    );

  const [mpesaPhone, setMpesaPhone] = useState("");

  useEffect(() => {
    if (!routeOverride) return;
    setAccountMode(routeOverride.accountMode);
    setPaymentMethod(routeOverride.servicePaymentMethod);
  }, [routeOverride]);

  // ---------------------------------------------------------
  // Contact selection
  // ---------------------------------------------------------

  const [contactModalOpen, setContactModalOpen] =
    useState(false);

  const [contactSearch, setContactSearch] = useState("");

  const [contacts, setContacts] =
    useState<ContactItem[]>([]);

  const [contactsLoading, setContactsLoading] =
    useState(false);

  // ---------------------------------------------------------
  // Submission and payment
  // ---------------------------------------------------------

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isSubmitted, setIsSubmitted] = useState(false);

  const [mpesaAvailable, setMpesaAvailable] =
    useState(false);

  const [createdErrandId, setCreatedErrandId] =
    useState("");

  const [createdPublicCode, setCreatedPublicCode] =
    useState("");

  const [createdFee, setCreatedFee] =
    useState<number | null>(null);

  const [paymentFeedback, setPaymentFeedback] =
    useState("");

  const [paymentNeedsAttention, setPaymentNeedsAttention] =
    useState(false);

  // ---------------------------------------------------------
  // Load available payment options and customer phone
  // ---------------------------------------------------------

  useEffect(() => {
    let active = true;

    dispatchGet<PaymentMethodsResponse>("paymentMethods")
      .then((result) => {
        if (!active) return;

        const available =
          result.paymentMethods?.mpesaInApp === true;

        setMpesaAvailable(available);

        if (!available) {
          setPaymentMethod("cash");
        }
      })
      .catch(() => {
        if (!active) return;

        setMpesaAvailable(false);
        setPaymentMethod("cash");
      });

    dispatchGet<CurrentUserResponse>("me")
      .then((result) => {
        if (!active) return;

        const currentPhone = result.user?.phone || "";

        if (currentPhone) {
          setMpesaPhone(toKenyanLocalNumber(currentPhone));
        }
      })
      .catch(() => undefined);

    return () => {
      active = false;
    };
  }, []);

  // ---------------------------------------------------------
  // Derived contact list
  // ---------------------------------------------------------

  const filteredContacts = useMemo(() => {
    const query = contactSearch.trim().toLowerCase();

    if (!query) return contacts;

    return contacts.filter((contact) => {
      const name = getContactName(contact).toLowerCase();
      const phone = getContactPhone(contact);

      return (
        name.includes(query) ||
        phone.toLowerCase().includes(query)
      );
    });
  }, [contacts, contactSearch]);

  // ---------------------------------------------------------
  // Shared overlay helpers
  // ---------------------------------------------------------

  function showReviewError(message: string) {
    showOverlay({
      type: "error",
      title: "Review delivery",
      message,
      showState: false,
    });
  }

  function showReviewWarning(message: string) {
    showOverlay({
      type: "warning",
      title: "Review delivery",
      message,
      showState: false,
    });
  }

  function openPaymentMethodOverlay() {
    const methods: PaymentMethod[] = [
      "cash",
      ...(mpesaAvailable ? ["in_app" as const] : []),
    ];

    showOverlay({
      type: "info",
      title: "Payment method",
      message: "Choose how you would like to pay SaMi.",
      showState: false,

      children: (
        <View style={{ gap: spacing.sm }}>
          {methods.map((method) => {
            const selected = paymentMethod === method;

            return (
              <Pressable
                key={method}
                accessibilityRole="button"
                accessibilityState={{ selected }}
                onPress={() => {
                  setPaymentMethod(method);
                  hideOverlay();
                }}
                style={{
                  minHeight: 56,
                  paddingHorizontal: spacing.md,
                  paddingVertical: spacing.sm,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: spacing.md,
                  borderRadius: 14,
                  borderWidth: 1,
                  borderColor: selected
                    ? colors.blue
                    : colors.border,
                  backgroundColor: selected
                    ? colors.blueSoft
                    : colors.surfaceElevated,
                }}
              >
                <Ionicons
                  name={
                    method === "cash"
                      ? "cash-outline"
                      : "phone-portrait-outline"
                  }
                  size={22}
                  color={colors.blue}
                />

                <Text
                  style={{
                    flex: 1,
                    color: colors.text,
                    fontSize: 15,
                    fontWeight: "800",
                  }}
                >
                  {method === "cash" ? "Cash" : "M-PESA"}
                </Text>

                <Ionicons
                  name={
                    selected
                      ? "checkmark-circle"
                      : "ellipse-outline"
                  }
                  size={21}
                  color={
                    selected
                      ? colors.blue
                      : colors.textMuted
                  }
                />
              </Pressable>
            );
          })}
        </View>
      ),
    });
  }

  // ---------------------------------------------------------
  // Load contacts only after the customer taps the button.
  // ---------------------------------------------------------

  async function openContacts() {
    if (Platform.OS === "web") {
      showReviewWarning(
        "Contact selection is available in the SaMi mobile app.",
      );
      return;
    }

    if (contactsLoading) return;

    setContactsLoading(true);
    Keyboard.dismiss();

    try {
      const permission =
        await Contacts.requestPermissionsAsync();

      if (!permission.granted) {
        showOverlay({
          type: "warning",
          title: "Contacts permission",
          message:
            "Allow SaMi to access contacts when requested so you can select a sender or receiver. You can also enter the details manually.",
          showState: false,
        });
        return;
      }

      const result = await Contacts.getContactsAsync({
        fields: [
          Contacts.Fields.Name,
          Contacts.Fields.PhoneNumbers,
        ],
        pageSize: 500,
      });

      const usableContacts = (
        result.data as unknown as ContactItem[]
      )
        .filter(
          (contact) =>
            getContactName(contact).length > 0 &&
            getContactPhone(contact).length > 0,
        )
        .sort((a, b) =>
          getContactName(a).localeCompare(getContactName(b)),
        );

      setContacts(usableContacts);
      setContactSearch("");
      setContactModalOpen(true);

      if (!usableContacts.length) {
        showReviewWarning(
          "No contacts with phone numbers were found. Enter the contact details manually.",
        );
      }
    } catch (cause) {
      showReviewError(
        cause instanceof Error
          ? cause.message
          : "SaMi could not open your contacts.",
      );
    } finally {
      setContactsLoading(false);
    }
  }

  function selectContact(contact: ContactItem) {
    const name = getContactName(contact);
    const phone = getContactPhone(contact);

    if (!name || !phone) {
      showReviewWarning(
        "This contact does not have a usable name and phone number.",
      );
      return;
    }

    setContactName(name);
    setContactPhone(toKenyanLocalNumber(phone));
    setContactModalOpen(false);
    setContactSearch("");
  }

  // ---------------------------------------------------------
  // Payment and request submission
  // ---------------------------------------------------------

  async function submitDelivery() {
    if (isSubmitting || isSubmitted) return;

    Keyboard.dismiss();

    if (!transportType) {
      showReviewError(
        "Your selected transport option is missing. Return to Route Selection and choose transport again.",
      );
      return;
    }

    const validPickup =
      Number.isFinite(pickupLatitude) &&
      Number.isFinite(pickupLongitude) &&
      pickupLatitude >= -90 &&
      pickupLatitude <= 90 &&
      pickupLongitude >= -180 &&
      pickupLongitude <= 180;

    const validDelivery =
      Number.isFinite(deliveryLatitude) &&
      Number.isFinite(deliveryLongitude) &&
      deliveryLatitude >= -90 &&
      deliveryLatitude <= 90 &&
      deliveryLongitude >= -180 &&
      deliveryLongitude <= 180;

    if (!validPickup || !validDelivery) {
      showReviewError(
        "Both pickup and delivery locations are required. Return to Route Selection and verify the route.",
      );
      return;
    }

    const normalizedContactPhone =
      mode === "shop" ? null : normalizeKenyanPhone(contactPhone);

    if (mode === "shop") {
      if (shoppingList.trim().length < 3) {
        showReviewError("Add the items you want your Runner to buy.");
        return;
      }
      if (preferredStore.trim().length < 2) {
        showReviewError("Enter the preferred shop or supermarket.");
        return;
      }
    } else {
      if (contactName.trim().length < 2) {
        showReviewError(
          `Enter the ${contactRole.toLowerCase()}'s name before confirming delivery.`,
        );
        return;
      }
      if (!normalizedContactPhone) {
        showReviewError(
          `Enter a valid Kenyan mobile number for the ${contactRole.toLowerCase()}.`,
        );
        return;
      }
    }

    let normalizedMpesaPhone: string | null = null;

    if (paymentMethod === "in_app") {
      if (!mpesaAvailable) {
        showReviewWarning(
          "M-PESA in-app payment is currently unavailable. Select Cash to continue.",
        );
        return;
      }

      normalizedMpesaPhone =
        normalizeKenyanPhone(mpesaPhone);

      if (!normalizedMpesaPhone) {
        showReviewError(
          "Enter a valid Kenyan M-PESA phone number.",
        );
        return;
      }
    }

    const safePickupLabel =
      pickupLabel.trim() || "Pickup location";

    const safeDeliveryLabel =
      deliveryLabel.trim() || "Delivery location";

    const message = optionalMessage.trim();

    const requestTitle =
      mode === "shop" ? "Shop & Deliver" : mode === "send" ? "Send delivery" : "Receive delivery";

    const descriptionParts = mode === "shop"
      ? [
          "Request type: Shop & Deliver",
          `Account type: ${accountMode === "business" ? "Business" : "Personal"}`,
          `Preferred shop: ${preferredStore.trim()}`,
          `Shopping list: ${shoppingList.trim()}`,
        ]
      : [
          `Request type: ${mode === "send" ? "Send" : "Receive"}`,
          `Account type: ${accountMode === "business" ? "Business" : "Personal"}`,
          `${contactRole} name: ${contactName.trim()}`,
          `${contactRole} phone: ${normalizedContactPhone}`,
        ];

    if (message) {
      descriptionParts.push(
        `Optional message to ${contactRole.toLowerCase()}: ${message}`,
      );
    }

    const requestDescription = descriptionParts.join("\n");

    const serviceArea = deriveServiceArea(
      safePickupLabel,
      safeDeliveryLabel,
    );

    const distanceKm =
      Number.isFinite(routeDistance) && routeDistance > 0
        ? routeDistance
        : 0;

    setIsSubmitting(true);

    try {
      // The backend recalculates the road route, transport fare,
      // service fee and commission using current database rates.
      // Never treat the phone's displayed fare as authoritative.
      const created = await dispatchPost<CreatedErrandResponse>(
        "createErrand",
        {
          title: requestTitle,
          category: mode === "shop" ? "shopping" : "pickup_delivery",
          description: requestDescription,
          serviceArea,

          pickupLocation: safePickupLabel,
          destinationLocation: safeDeliveryLabel,

          pickupLatitude,
          pickupLongitude,
          destinationLatitude: deliveryLatitude,
          destinationLongitude: deliveryLongitude,

          distanceKm,
          itemSize: "none",
          itemBudgetAmount: null,
          priority: "standard",

          transportType,
          routeStops,
          servicePaymentMethod: paymentMethod,
        },
      );

      const errandId = created.errand?.id;
      const publicCode = created.errand?.public_code;

      if (!errandId) {
        throw new Error(
          "The request was accepted but its reference could not be read. Check My Errands before submitting again.",
        );
      }

      const serverFee = Number(
        created.price?.serviceFee ??
          created.errand?.service_fee_amount ??
          transportEstimate ??
          0,
      );

      setCreatedErrandId(errandId);
      setCreatedPublicCode(publicCode || errandId);
      setCreatedFee(
        Number.isFinite(serverFee) ? serverFee : null,
      );

      let feedback =
        paymentMethod === "cash"
          ? "Cash is selected for SaMi's service fee. Seller or goods costs remain separate."
          : "Your delivery request has been created.";

      let needsAttention = false;

      // Starting an M-PESA prompt happens only after the errand
      // has been successfully saved by createErrand.
      if (
        paymentMethod === "in_app" &&
        normalizedMpesaPhone
      ) {
        try {
          const checkout = await apiRequest<{
            ok: boolean;
            status: string;
            customerMessage?: string;
            message?: string;
          }>(
            "/api/payments/mpesa/checkout",
            {
              method: "POST",
              body: {
                errandId,
                phone: normalizedMpesaPhone,
              },
            },
          );

if (checkout.ok !== true || checkout.status !== "pending") {
  throw new Error(
    checkout.message || "M-PESA checkout was not successfully initiated.",
  );
}

feedback =
  checkout.customerMessage?.trim() ||
  checkout.message?.trim() ||
  "The M-PESA payment prompt was requested. Follow the prompt on your phone. Payment is not confirmed until SaMi receives confirmation.";
        } catch {
          needsAttention = true;
          feedback =
            "Your delivery request was saved, but the M-PESA prompt could not be started. Open your request to check payment status and retry.";
        }
      }

      setPaymentFeedback(feedback);
      setPaymentNeedsAttention(needsAttention);
      setIsSubmitted(true);

      hideOverlay();

      router.replace({
        pathname: "/(app)/errand/[id]/tracking",
        params: {
          id: errandId,
          publicCode: publicCode || errandId,
          paymentNotice: feedback,
          paymentNeedsAttention: needsAttention ? "1" : "0",
        },
      } as never);
    } catch (cause) {
      showOverlay({
        type: "error",
        title: "Delivery not submitted",
        message:
          cause instanceof Error
            ? cause.message
            : "SaMi could not submit this delivery. Please review the details and try again.",
        showState: false,
      });
    } finally {
      setIsSubmitting(false);
    }
  }

  // ---------------------------------------------------------
  // Navigation
  // ---------------------------------------------------------

  function openRouteEditor() {
    if (isSubmitting || isSubmitted) return;

    Keyboard.dismiss();
    router.push({
      pathname: "/(app)/services/route",
      params: {
        mode: routeDraftMode,
        category: mode === "shop" ? "shopping" : "pickup_delivery",
        reviewEdit: "1",
        pickupLat: String(pickupLatitude),
        pickupLng: String(pickupLongitude),
        pickupLabel,
        deliveryLat: String(deliveryLatitude),
        deliveryLng: String(deliveryLongitude),
        deliveryLabel,
        routeStops: JSON.stringify(routeStops),
        transportType: transportType || "",
        transportFareAmount: String(transportEstimate ?? ""),
        routeDistanceKm: String(routeDistance || ""),
        routeDurationSeconds: String(routeDurationSeconds || ""),
        accountMode,
        servicePaymentMethod: paymentMethod,
      },
    } as never);
  }

  function openCreatedRequest() {
    if (!createdErrandId) return;

    router.replace({
      pathname: "/(app)/errand/[id]/tracking",
      params: {
        id: createdErrandId,
        publicCode: createdPublicCode || createdErrandId,
        paymentNotice: paymentFeedback,
        paymentNeedsAttention: paymentNeedsAttention ? "1" : "0",
      },
    } as never);
  }

  // ---------------------------------------------------------
// Navigation
// ---------------------------------------------------------

function goBackToRoute() {
  if (isSubmitting) return;

  Keyboard.dismiss();
  router.back();
}

  // ---------------------------------------------------------
  // Selected transport and price
  // ---------------------------------------------------------

  const displayPrice = isSubmitted
    ? createdFee
    : transportEstimate;

  // ---------------------------------------------------------
  // Screen
  // ---------------------------------------------------------

  return (
    <SafeAreaView
      edges={["top", "left", "right", "bottom"]}
      style={[
        common.screen,
        { backgroundColor: colors.paper },
      ]}
    >
<StatusBar
  style={isDark ? "light" : "dark"}
/>

      {isSubmitted ? (
        <ScrollView
          contentContainerStyle={[
            common.content,
            {
              flexGrow: 1,
              justifyContent: "center",
              paddingBottom: spacing.xxxl,
            },
          ]}
        >
          <View
            style={[
              common.card,
              {
                alignItems: "center",
                paddingVertical: spacing.xxxl,
                gap: spacing.lg,
              },
            ]}
          >
            <View
              style={{
                width: 76,
                height: 76,
                borderRadius: 38,
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: colors.successSoft,
              }}
            >
              <Ionicons
                name="checkmark-circle"
                size={48}
                color={colors.success}
              />
            </View>

            <Text
              style={[
                common.title,
                { fontSize: 25, textAlign: "center" },
              ]}
            >
              Delivery request submitted
            </Text>

            <Text
              style={[
                common.subtitle,
                { textAlign: "center" },
              ]}
            >
              SaMi has received your request and started the runner dispatch process.
            </Text>

            <View
              style={{
                width: "100%",
                borderRadius: 16,
                padding: spacing.lg,
                backgroundColor: colors.blueSoft,
                gap: spacing.sm,
              }}
            >
              <Text style={common.eyebrow}>
                REQUEST REFERENCE
              </Text>

              <Text
                style={{
                  fontSize: 21,
                  lineHeight: 28,
                  fontWeight: "900",
                  color: colors.text,
                }}
              >
                {createdPublicCode}
              </Text>

              <View
                style={{
                  height: 1,
                  backgroundColor: colors.border,
                }}
              />

              <Text style={common.label}>
                SaMi service fee
              </Text>

              <Text
                style={{
                  fontSize: 27,
                  fontWeight: "900",
                  color: colors.text,
                }}
              >
                {formatKes(createdFee)}
              </Text>

              <Text style={common.subtitle}>
                {paymentFeedback}
              </Text>
            </View>

            {paymentNeedsAttention ? (
              <View style={common.error}>
                <Text style={{ color: colors.red, lineHeight: 20 }}>
                  M-PESA needs your attention. Check the payment status in the request before trying again.
                </Text>
              </View>
            ) : null}

            <Pressable
              accessibilityRole="button"
              onPress={openCreatedRequest}
              style={[
                common.primaryButton,
                { width: "100%" },
              ]}
            >
              <Text style={common.primaryButtonText}>
                View delivery request
              </Text>
            </Pressable>

            <Pressable
              accessibilityRole="button"
              onPress={() =>
                router.replace("/(app)/errands" as never)
              }
              style={[
                common.secondaryButton,
                { width: "100%" },
              ]}
            >
              <Text style={common.secondaryButtonText}>
                View my errands
              </Text>
            </Pressable>
          </View>
        </ScrollView>
      ) : (
        <>
          <ScrollView
            contentContainerStyle={{
              paddingHorizontal: spacing.lg,
              paddingTop: spacing.md,
              paddingBottom: 220 + insets.bottom,
              gap: spacing.md,
            }}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
          >
            {/* HEADER */}
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: spacing.md,
                marginBottom: spacing.xs,
              }}
            >
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Back to route selection"
                onPress={goBackToRoute}
                style={{
                  width: 44,
                  height: 44,
                  alignItems: "center",
                  justifyContent: "center",
                  borderRadius: 14,
                  borderWidth: 1,
                  borderColor: colors.border,
                  backgroundColor: colors.surface,
                }}
              >
                <Ionicons
                  name="arrow-back"
                  size={23}
                  color={colors.text}
                />
              </Pressable>

              <View style={{ flex: 1, gap: 3 }}>
                <Text style={common.eyebrow}>
                  {mode === "shop" ? "SHOP & DELIVER" : "PICK UP & DELIVER"}
                </Text>

                <Text
                  style={[
                    common.title,
                    { fontSize: 25, lineHeight: 31 },
                  ]}
                >
                  {mode === "shop" ? "Review shopping errand" : "Review delivery"}
                </Text>
              </View>
            </View>

            {/* PICKUP */}
            <Pressable
              accessibilityRole="button"
              onPress={openRouteEditor}
              style={[
                common.card,
                {
                  flexDirection: "row",
                  alignItems: "center",
                  gap: spacing.md,
                },
              ]}
            >
              <View
                style={{
                  width: 42,
                  height: 42,
                  borderRadius: 14,
                  alignItems: "center",
                  justifyContent: "center",
                  backgroundColor: colors.blueSoft,
                }}
              >
                <Ionicons
                  name="cube-outline"
                  size={24}
                  color={colors.blue}
                />
              </View>

              <View style={{ flex: 1, gap: 4 }}>
                <Text style={common.subtitle}>
                  {mode === "shop" ? "Preferred shop location" : "Pickup location"}
                </Text>

                <Text
                  style={{
                    fontSize: 15,
                    fontWeight: "800",
                    lineHeight: 21,
                    color: colors.text,
                  }}
                >
                  {pickupLabel || "Pickup address not available"}
                </Text>

                {routeDurationMinutes ? (
                  <Text
                    style={{
                      color: colors.textMuted,
                      fontSize: 12,
                      fontWeight: "700",
                    }}
                  >
                    Estimated route: about {routeDurationMinutes} min
                  </Text>
                ) : null}
              </View>

              <Ionicons
                name="chevron-forward"
                size={22}
                color={colors.textMuted}
              />
            </Pressable>

            {mode === "shop" ? (
              <View style={common.card}>
                <Text style={{ color: colors.text, fontSize: 18, fontWeight: "900" }}>
                  What should we buy?
                </Text>
                <Text style={common.subtitle}>
                  List items and quantities. The Runner buys them from the selected shop; goods are paid for separately from the SaMi service fee.
                </Text>
                <TextInput
                  value={shoppingList}
                  onChangeText={setShoppingList}
                  placeholder="Example: 2 loaves of bread, 1 litre of milk, 1 kg of rice"
                  placeholderTextColor={colors.muted}
                  multiline
                  maxLength={1800}
                  textAlignVertical="top"
                  style={[common.input, { minHeight: 105, paddingTop: spacing.md }]}
                />
                <Text style={{ color: colors.text, fontSize: 16, fontWeight: "800" }}>
                  Preferred shop
                </Text>
                <TextInput
                  value={preferredStore}
                  onChangeText={setPreferredStore}
                  placeholder="Enter supermarket or shop name"
                  placeholderTextColor={colors.muted}
                  autoCapitalize="words"
                  maxLength={120}
                  style={common.input}
                />
              </View>
            ) : (
            <>
            {/* RECEIVER / SENDER */}
            <View style={common.card}>
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: spacing.sm,
                }}
              >
                <Text
                  style={{
                    fontSize: 18,
                    fontWeight: "900",
                    color: colors.text,
                  }}
                >
                  {contactRole}
                </Text>

                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Add ${contactRole.toLowerCase()} from contacts`}
                  onPress={openContacts}
                  disabled={contactsLoading}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 6,
                  }}
                >
                  {contactsLoading ? (
                    <ActivityIndicator
                      size="small"
                      color={colors.green}
                    />
                  ) : (
                    <Ionicons
                      name="person-add-outline"
                      size={17}
                      color={colors.green}
                    />
                  )}

                  <Text
                    style={{
                      fontSize: 13,
                      fontWeight: "800",
                      color: colors.green,
                    }}
                  >
                    Add from Contacts
                  </Text>
                </Pressable>
              </View>

              <TextInput
                value={contactName}
                onChangeText={setContactName}
                placeholder="Name"
                placeholderTextColor={colors.muted}
                autoCapitalize="words"
                style={common.input}
              />

              <View
                style={{
                  flexDirection: "row",
                  gap: spacing.sm,
                  alignItems: "stretch",
                }}
              >
                <View
                  style={{
                    minWidth: 106,
                    minHeight: 52,
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: 7,
                    paddingHorizontal: spacing.sm,
                    borderRadius: 13,
                    borderWidth: 1,
                    borderColor: colors.border,
                    backgroundColor: colors.surface,
                  }}
                >
                  <Text style={{ fontSize: 19 }}>
                    🇰🇪
                  </Text>

                  <Text
                    style={{
                      color: colors.text,
                      fontSize: 15,
                      fontWeight: "800",
                    }}
                  >
                    +254
                  </Text>

                  <Ionicons
                    name="chevron-down"
                    size={17}
                    color={colors.textMuted}
                  />
                </View>

                <TextInput
                  value={contactPhone}
                  onChangeText={(value) =>
                    setContactPhone(
                      value.replace(/[^\d]/g, "").slice(0, 10),
                    )
                  }
                  placeholder="Phone number"
                  placeholderTextColor={colors.muted}
                  keyboardType="phone-pad"
                  maxLength={10}
                  style={[
                    common.input,
                    { flex: 1, minWidth: 0 },
                  ]}
                />
              </View>

              <Text
                style={{
                  color: colors.textMuted,
                  fontSize: 12,
                  lineHeight: 17,
                }}
              >
                {mode === "send"
                  ? "The person receiving this parcel will be contacted using these details."
                  : "The person handing over this parcel will be contacted using these details."}
              </Text>
            </View>
            </>
            )}

            {/* DELIVERY */}
            <Pressable
              accessibilityRole="button"
              onPress={openRouteEditor}
              style={[
                common.card,
                {
                  flexDirection: "row",
                  alignItems: "center",
                  gap: spacing.md,
                },
              ]}
            >
              <View
                style={{
                  width: 42,
                  height: 42,
                  borderRadius: 14,
                  alignItems: "center",
                  justifyContent: "center",
                  backgroundColor: colors.successSoft,
                }}
              >
                <Ionicons
                  name="location-outline"
                  size={25}
                  color={colors.success}
                />
              </View>

              <View style={{ flex: 1, gap: 4 }}>
                <Text style={common.subtitle}>
                  Delivery location
                </Text>

                <Text
                  style={{
                    fontSize: 15,
                    lineHeight: 21,
                    fontWeight: "800",
                    color: colors.text,
                  }}
                >
                  {deliveryLabel || "Delivery address not available"}
                </Text>

                <Text
                  style={{
                    color: colors.textMuted,
                    fontSize: 12,
                    fontWeight: "700",
                  }}
                >
                  {routeDistance > 0
                    ? `${routeDistance.toFixed(2)} km road distance`
                    : "Route distance confirmed on submission"}
                </Text>
              </View>

              <Ionicons
                name="chevron-forward"
                size={22}
                color={colors.textMuted}
              />
            </Pressable>

            {/* OPTIONAL MESSAGE */}
            <View style={common.card}>
              <Text
                style={{
                  color: colors.text,
                  fontSize: 17,
                  fontWeight: "900",
                }}
              >
                {optionalMessageLabel}
              </Text>

              <TextInput
                value={optionalMessage}
                onChangeText={setOptionalMessage}
                placeholder="Add a message or additional instructions..."
                placeholderTextColor={colors.muted}
                multiline
                maxLength={500}
                textAlignVertical="top"
                style={[
                  common.input,
                  {
                    minHeight: 82,
                    paddingTop: spacing.md,
                  },
                ]}
              />

              <Text
                style={{
                  fontSize: 11,
                  color: colors.textMuted,
                  textAlign: "right",
                }}
              >
                Optional · {optionalMessage.length}/500
              </Text>
            </View>

            {/* TRANSPORT REQUIREMENTS */}
            <View
              style={[
                common.card,
                {
                  flexDirection: "row",
                  alignItems: "center",
                  gap: spacing.md,
                },
              ]}
            >
              <View style={{ flex: 1, gap: spacing.sm }}>
                <Text
                  style={{
                    color: colors.text,
                    fontSize: 17,
                    fontWeight: "900",
                  }}
                >
                  Check requirements
                </Text>

                <Text
                  style={{
                    color: colors.textMuted,
                    fontSize: 13,
                    fontWeight: "700",
                  }}
                >
                  {transport?.title || "Selected transport"}
                </Text>

                {(transport?.requirements || []).map(
                  (requirement) => (
                    <View
                      key={requirement}
                      style={{
                        flexDirection: "row",
                        alignItems: "flex-start",
                        gap: 6,
                      }}
                    >
                      <Text
                        style={{
                          color: colors.textMuted,
                          fontSize: 13,
                          lineHeight: 19,
                        }}
                      >
                        •
                      </Text>

                      <Text
                        style={{
                          flex: 1,
                          color: colors.textMuted,
                          fontSize: 13,
                          lineHeight: 19,
                        }}
                      >
                        {requirement}
                      </Text>
                    </View>
                  ),
                )}
              </View>

              {transport ? (
                <Image
                  source={transport.image}
                  resizeMode="contain"
                  style={{
                    width: 118,
                    height: 94,
                  }}
                />
              ) : null}
            </View>

            {/* RESTRICTED ITEMS */}
            <View style={common.card}>
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: spacing.sm,
                }}
              >
                <Ionicons
                  name="alert-circle-outline"
                  size={21}
                  color={colors.red}
                />

                <Text
                  style={{
                    color: colors.text,
                    fontSize: 17,
                    fontWeight: "900",
                  }}
                >
                  What cannot be sent
                </Text>
              </View>

              <Text
                style={{
                  color: colors.textMuted,
                  fontSize: 13,
                  lineHeight: 20,
                }}
              >
                Illegal or restricted goods, weapons, explosives,
                dangerous or hazardous materials, and any other
                items prohibited by law or SaMi's service terms
                cannot be transported.
              </Text>

              <Text
                style={{
                  color: colors.textMuted,
                  fontSize: 12,
                  lineHeight: 18,
                }}
              >
                The Runner may refuse a parcel that is unsafe,
                incorrectly described, or exceeds the selected
                transport's safe carrying capacity.
              </Text>
            </View>

            {/* TERMS */}
            <View
              style={[
                common.card,
                { backgroundColor: colors.surface },
              ]}
            >
              <Text
                style={{
                  color: colors.textMuted,
                  fontSize: 13,
                  lineHeight: 20,
                }}
              >
                By confirming this delivery, you confirm that
                the item description and contact details are
                accurate, and that the parcel is legal and safe
                to transport. Items are carried subject to
                SaMi's service terms and applicable laws.
              </Text>
            </View>

            {/* M-PESA PHONE */}
            {paymentMethod === "in_app" ? (
              <View style={common.card}>
                <Text
                  style={{
                    color: colors.text,
                    fontSize: 16,
                    fontWeight: "900",
                  }}
                >
                  M-PESA payment number
                </Text>

                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: spacing.sm,
                  }}
                >
                  <View
                    style={{
                      minHeight: 50,
                      paddingHorizontal: spacing.md,
                      borderRadius: 13,
                      borderWidth: 1,
                      borderColor: colors.border,
                      justifyContent: "center",
                    }}
                  >
                    <Text
                      style={{
                        color: colors.text,
                        fontWeight: "800",
                      }}
                    >
                      +254
                    </Text>
                  </View>

                  <TextInput
                    value={mpesaPhone}
                    onChangeText={(value) =>
                      setMpesaPhone(
                        value.replace(/[^\d]/g, "").slice(0, 10),
                      )
                    }
                    placeholder="Phone number"
                    placeholderTextColor={colors.muted}
                    keyboardType="phone-pad"
                    maxLength={10}
                    style={[
                      common.input,
                      { flex: 1 },
                    ]}
                  />
                </View>

                <Text style={common.subtitle}>
                  SaMi will request the service-fee payment
                  through an M-PESA prompt. Payment is not
                  confirmed until the payment provider confirms it.
                </Text>
              </View>
            ) : null}
          </ScrollView>

          {/* FIXED BOTTOM BAR */}
          <View
            style={{
              position: "absolute",
              left: 0,
              right: 0,
              bottom: 0,
              paddingHorizontal: spacing.lg,
              paddingTop: spacing.md,
              paddingBottom: Math.max(insets.bottom, spacing.sm),
              backgroundColor: colors.surfaceElevated,
              borderTopWidth: 1,
              borderTopColor: colors.border,
              gap: spacing.md,
            }}
          >
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: spacing.sm,
              }}
            >
              {/* PERSONAL / BUSINESS */}
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  padding: 3,
                  borderRadius: 26,
                  backgroundColor: colors.blueSoft,
                  gap: 2,
                }}
              >
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Personal account"
                  accessibilityState={{
                    selected: accountMode === "personal",
                  }}
                  onPress={() => setAccountMode("personal")}
                  style={{
                    width: 41,
                    height: 41,
                    borderRadius: 22,
                    alignItems: "center",
                    justifyContent: "center",
                    backgroundColor:
                      accountMode === "personal"
                        ? colors.surface
                        : "transparent",
                  }}
                >
                  <Ionicons
                    name="person"
                    size={19}
                    color={
                      accountMode === "personal"
                        ? colors.blue
                        : colors.textMuted
                    }
                  />
                </Pressable>

                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Business account"
                  accessibilityState={{
                    selected: accountMode === "business",
                  }}
                  onPress={() => setAccountMode("business")}
                  style={{
                    width: 41,
                    height: 41,
                    borderRadius: 22,
                    alignItems: "center",
                    justifyContent: "center",
                    backgroundColor:
                      accountMode === "business"
                        ? colors.surface
                        : "transparent",
                  }}
                >
                  <Ionicons
                    name="briefcase"
                    size={19}
                    color={
                      accountMode === "business"
                        ? colors.blue
                        : colors.textMuted
                    }
                  />
                </Pressable>
              </View>

              {/* PAYMENT */}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Change payment method"
                onPress={openPaymentMethodOverlay}
                style={{
                  flex: 1,
                  minWidth: 0,
                  minHeight: 46,
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 6,
                  paddingHorizontal: spacing.sm,
                  borderRadius: 24,
                  borderWidth: 1,
                  borderColor: colors.border,
                  backgroundColor: colors.surface,
                }}
              >
                <Ionicons
                  name={
                    paymentMethod === "cash"
                      ? "cash-outline"
                      : "phone-portrait-outline"
                  }
                  size={19}
                  color={colors.text}
                />

                <Text
                  numberOfLines={1}
                  style={{
                    flexShrink: 1,
                    color: colors.text,
                    fontSize: 14,
                    fontWeight: "800",
                  }}
                >
                  {paymentMethod === "cash" ? "Cash" : "M-PESA"}
                </Text>

                <Ionicons
                  name="chevron-down"
                  size={17}
                  color={colors.textMuted}
                />
              </Pressable>

              {/* AMOUNT */}
              <View
                style={{
                  alignItems: "flex-end",
                  minWidth: 94,
                }}
              >
                <Text
                  style={{
                    color: colors.textMuted,
                    fontSize: 10,
                    fontWeight: "800",
                  }}
                >
                  SERVICE FEE
                </Text>

                <Text
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  style={{
                    color: colors.text,
                    fontSize: 17,
                    fontWeight: "900",
                  }}
                >
                  {formatKes(displayPrice)}
                </Text>
              </View>
            </View>

            <Pressable
              accessibilityRole="button"
              disabled={isSubmitting}
              onPress={submitDelivery}
              style={[
                common.primaryButton,
                {
                  minHeight: 55,
                  borderRadius: 28,
                  backgroundColor: colors.green,
                  opacity: isSubmitting ? 0.7 : 1,
                },
              ]}
            >
              {isSubmitting ? (
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: spacing.sm,
                  }}
                >
                  <ActivityIndicator
                    color="#FFFFFF"
                    size="small"
                  />

                  <Text style={common.primaryButtonText}>
                    {mode === "shop" ? "Submitting shopping errand..." : "Submitting delivery..."}
                  </Text>
                </View>
              ) : (
                <Text style={common.primaryButtonText}>
                  {mode === "shop" ? "Place shopping errand" : "Confirm delivery"}
                </Text>
              )}
            </Pressable>
          </View>
        </>
      )}

      {/* CONTACT PICKER MODAL */}
      <Modal
        visible={contactModalOpen}
        transparent
        animationType="slide"
        statusBarTranslucent
        onRequestClose={() => setContactModalOpen(false)}
      >
        <KeyboardAvoidingView
          behavior={Platform.OS === "ios" ? "padding" : undefined}
          style={{
            flex: 1,
            justifyContent: "flex-end",
            backgroundColor: "rgba(0,0,0,0.48)",
          }}
        >
          <View
            style={{
              maxHeight: "82%",
              minHeight: "48%",
              paddingTop: spacing.lg,
              paddingHorizontal: spacing.lg,
              paddingBottom: Math.max(insets.bottom, spacing.lg),
              backgroundColor: colors.surfaceElevated,
              borderTopLeftRadius: 26,
              borderTopRightRadius: 26,
              gap: spacing.md,
            }}
          >
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
              }}
            >
              <View style={{ flex: 1, gap: 3 }}>
                <Text
                  style={{
                    color: colors.text,
                    fontSize: 20,
                    fontWeight: "900",
                  }}
                >
                  Choose {contactRole.toLowerCase()}
                </Text>

                <Text style={common.subtitle}>
                  Select a contact with a phone number.
                </Text>
              </View>

              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Close contacts"
                onPress={() => setContactModalOpen(false)}
                style={{
                  width: 40,
                  height: 40,
                  borderRadius: 20,
                  alignItems: "center",
                  justifyContent: "center",
                  backgroundColor: colors.blueSoft,
                }}
              >
                <Ionicons
                  name="close"
                  size={23}
                  color={colors.text}
                />
              </Pressable>
            </View>

            <TextInput
              value={contactSearch}
              onChangeText={setContactSearch}
              placeholder="Search contacts"
              placeholderTextColor={colors.muted}
              style={common.input}
            />

            <FlatList
              data={filteredContacts}
              keyExtractor={(item) => item.id}
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
              ListEmptyComponent={
                <View style={{ paddingVertical: spacing.xl }}>
                  <Text
                    style={[
                      common.subtitle,
                      { textAlign: "center" },
                    ]}
                  >
                    No matching contacts found.
                  </Text>
                </View>
              }
              renderItem={({ item }) => (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => selectContact(item)}
                  style={{
                    minHeight: 65,
                    flexDirection: "row",
                    alignItems: "center",
                    gap: spacing.md,
                    borderBottomWidth: 1,
                    borderBottomColor: colors.border,
                  }}
                >
                  <View
                    style={{
                      width: 42,
                      height: 42,
                      borderRadius: 22,
                      alignItems: "center",
                      justifyContent: "center",
                      backgroundColor: colors.blueSoft,
                    }}
                  >
                    <Ionicons
                      name="person-outline"
                      size={20}
                      color={colors.blue}
                    />
                  </View>

                  <View style={{ flex: 1, gap: 3 }}>
                    <Text
                      style={{
                        color: colors.text,
                        fontSize: 15,
                        fontWeight: "800",
                      }}
                    >
                      {getContactName(item)}
                    </Text>

                    <Text style={common.subtitle}>
                      {getContactPhone(item)}
                    </Text>
                  </View>

                  <Ionicons
                    name="chevron-forward"
                    size={19}
                    color={colors.textMuted}
                  />
                </Pressable>
              )}
            />
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </SafeAreaView>
  );
}
