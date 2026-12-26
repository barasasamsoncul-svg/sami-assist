import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  BackHandler,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from "react-native";
import { router, Stack, useFocusEffect, useLocalSearchParams } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";

import { apiRequest } from "@/api";
import { useSaMiTheme } from "@/theme";

type CompletionPayment = {
  payment: {
    errandId: string;
    publicCode: string;
    amount: number;
    currency: string;
    paymentMethod: "cash" | "in_app" | string;
    paymentStatus: string;
    cashCollectedAmount: number;
    paymentConfirmed: boolean;
  };
  runner: {
    status: string;
    errandStage: string;
    completed: boolean;
  };
  customerStatus: string;
  ratingSubmitted: boolean;
  readyForRating: boolean;
};

function formatAmount(amount: number, currency: string) {
  const prefix = currency.trim().toUpperCase() === "KES" ? "KSh" : currency.trim().toUpperCase();
  return `${prefix} ${amount.toLocaleString("en-KE", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  })}`;
}

function normalizePhone(value: string) {
  let phone = value.replace(/[\s()-]/g, "");
  if (phone.startsWith("+")) phone = phone.slice(1);
  if (phone.startsWith("0")) phone = "254" + phone.slice(1);
  if (/^[71]\d{8}$/.test(phone)) phone = "254" + phone;
  return /^254(?:7|1)\d{8}$/.test(phone) ? phone : null;
}

export default function CustomerCompletionPaymentScreen() {
  const params = useLocalSearchParams<{ id?: string | string[] }>();
  const errandId = Array.isArray(params.id) ? params.id[0] : params.id;
  const insets = useSafeAreaInsets();
  const { colors, spacing } = useSaMiTheme();

  const [data, setData] = useState<CompletionPayment | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [phone, setPhone] = useState("");
  const [checkoutBusy, setCheckoutBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const requestInFlightRef = useRef(false);
  const navigationRef = useRef(false);

  const goToRating = useCallback(() => {
    if (!errandId || navigationRef.current) return;
    navigationRef.current = true;
    router.replace({
      pathname: "/(app)/errand/[id]/rating",
      params: { id: errandId },
    } as never);
  }, [errandId]);

  const loadPayment = useCallback(async (showSpinner = false) => {
    if (!errandId || requestInFlightRef.current) return;
    requestInFlightRef.current = true;
    if (showSpinner) setLoading(true);
    setRefreshing(!showSpinner);
    try {
      const result = await apiRequest<CompletionPayment>(
        `/api/customer/errands/${encodeURIComponent(errandId)}/completion-payment`,
      );
      setData(result);
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Payment details could not be loaded.");
    } finally {
      requestInFlightRef.current = false;
      setLoading(false);
      setRefreshing(false);
    }
  }, [errandId]);

  useEffect(() => {
    void loadPayment(true);
  }, [loadPayment]);

  useEffect(() => {
    if (data?.ratingSubmitted) {
      navigationRef.current = true;
      router.dismissAll();
      router.replace("/(app)" as never);
      return;
    }
    if (data?.readyForRating) goToRating();
  }, [data?.ratingSubmitted, data?.readyForRating, goToRating]);

  useEffect(() => {
    if (!errandId || navigationRef.current) return;
    const timer = setInterval(() => {
      void loadPayment(false);
    }, 3000);
    return () => clearInterval(timer);
  }, [errandId, loadPayment]);

  useFocusEffect(
    useCallback(() => {
      const subscription = BackHandler.addEventListener("hardwareBackPress", () => true);
      return () => subscription.remove();
    }, []),
  );

  const startMpesPayment = useCallback(async () => {
    if (!errandId || checkoutBusy) return;
    const normalizedPhone = normalizePhone(phone);
    if (!normalizedPhone) {
      setError("Enter a valid Kenyan M-PESA number, such as 07XXXXXXXX.");
      return;
    }

    setCheckoutBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await apiRequest<{
        status: string;
        customerMessage?: string;
        message?: string;
      }>("/api/payments/mpesa/checkout", {
        method: "POST",
        body: { errandId, phone: normalizedPhone },
      });
      setNotice(result.customerMessage || result.message || "M-PESA prompt sent. Confirm it on your phone.");
      await loadPayment(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "M-PESA checkout could not be started.");
    } finally {
      setCheckoutBusy(false);
    }
  }, [errandId, phone, checkoutBusy, loadPayment]);

  const payment = data?.payment;
  const isInApp = payment?.paymentMethod === "in_app";
  const inAppPending = isInApp && ["pending", "verification_pending"].includes(payment?.paymentStatus ?? "");

  return (
    <>
      <Stack.Screen options={{ headerShown: false, gestureEnabled: false }} />
      <SafeAreaView edges={["top", "left", "right", "bottom"]} style={{ flex: 1, backgroundColor: colors.paper }}>
        <View style={{
          minHeight: 60,
          paddingHorizontal: spacing.lg,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: colors.surface,
          borderBottomWidth: 1,
          borderBottomColor: colors.border,
        }}>
          <Text style={{ color: colors.text, fontSize: 18, fontWeight: "900" }}>
            Complete payment
          </Text>
        </View>

        {loading && !data ? (
          <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: spacing.md }}>
            <ActivityIndicator color={colors.blue} size="large" />
            <Text style={{ color: colors.textMuted }}>Loading your payment…</Text>
          </View>
        ) : payment ? (
          <>
            <ScrollView
              showsVerticalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg, flexGrow: 1 }}
            >
              <View style={{
                borderRadius: 22,
                padding: spacing.xl,
                alignItems: "center",
                gap: spacing.sm,
                backgroundColor: colors.navy,
                borderWidth: 1,
                borderColor: colors.amber,
              }}>
                <Text style={{ color: "#E5D1A0", fontSize: 12, fontWeight: "900", letterSpacing: 1 }}>
                  SERVICE FEE · {data?.payment.publicCode}
                </Text>
                <Text style={{ color: "#FFFFFF", fontSize: 34, fontWeight: "900", fontVariant: ["tabular-nums"] }}>
                  {formatAmount(payment.amount, payment.currency)}
                </Text>
                <Text style={{ color: "#E5D1A0", fontSize: 12, fontWeight: "700" }}>
                  {payment.paymentMethod === "cash" ? "Cash payment" : "M-PESA payment"}
                </Text>
              </View>

              {payment.paymentConfirmed ? (
                <View style={{
                  padding: spacing.lg,
                  borderRadius: 16,
                  backgroundColor: colors.successSoft,
                  borderColor: colors.success,
                  borderWidth: 1,
                  gap: spacing.sm,
                }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.sm }}>
                    <Ionicons name="checkmark-circle" size={22} color={colors.success} />
                    <Text style={{ color: colors.success, fontSize: 15, fontWeight: "900" }}>
                      Payment confirmed
                    </Text>
                  </View>
                  <Text style={{ color: colors.text, fontSize: 13, lineHeight: 19 }}>
                    {isInApp
                      ? "M-PESA confirmed your payment."
                      : "Your Runner recorded the cash payment."}
                    {" "}Waiting for the Runner to finish the errand before your rating screen opens.
                  </Text>
                </View>
              ) : payment.paymentMethod === "cash" ? (
                <View style={{
                  padding: spacing.lg,
                  borderRadius: 16,
                  backgroundColor: colors.warningSoft,
                  borderColor: colors.border,
                  borderWidth: 1,
                  gap: spacing.sm,
                }}>
                  <Text style={{ color: colors.text, fontSize: 15, fontWeight: "900" }}>
                    Pay your Runner in cash
                  </Text>
                  <Text style={{ color: colors.text, fontSize: 13, lineHeight: 19 }}>
                    Give {formatAmount(payment.amount, payment.currency)} to your Runner. Your Runner will confirm the cash collection in SaMi. The app will move you to rating once completion is submitted.
                  </Text>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.sm }}>
                    <ActivityIndicator size="small" color={colors.warning} />
                    <Text style={{ color: colors.textMuted, fontSize: 12, fontWeight: "700" }}>
                      {refreshing ? "Checking Runner confirmation…" : "Waiting for Runner confirmation"}
                    </Text>
                  </View>
                </View>
              ) : (
                <View style={{
                  padding: spacing.lg,
                  borderRadius: 16,
                  backgroundColor: colors.surface,
                  borderColor: colors.border,
                  borderWidth: 1,
                  gap: spacing.md,
                }}>
                  <Text style={{ color: colors.text, fontSize: 15, fontWeight: "900" }}>
                    Pay with M-PESA
                  </Text>
                  <Text style={{ color: colors.textMuted, fontSize: 13, lineHeight: 19 }}>
                    Enter the number that should receive the M-PESA prompt. Your payment is complete only after Safaricom confirms it.
                  </Text>
                  <TextInput
                    value={phone}
                    onChangeText={setPhone}
                    placeholder="07XXXXXXXX"
                    placeholderTextColor={colors.textMuted}
                    keyboardType="phone-pad"
                    editable={!checkoutBusy && !inAppPending}
                    style={{
                      minHeight: 52,
                      borderRadius: 13,
                      borderWidth: 1,
                      borderColor: colors.border,
                      backgroundColor: colors.paper,
                      color: colors.text,
                      paddingHorizontal: spacing.md,
                      fontSize: 16,
                    }}
                  />
                  {inAppPending ? (
                    <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.sm }}>
                      <ActivityIndicator color={colors.warning} />
                      <Text style={{ color: colors.textMuted, fontSize: 12 }}>
                        M-PESA prompt sent. Waiting for payment confirmation…
                      </Text>
                    </View>
                  ) : (
                    <Pressable
                      disabled={checkoutBusy || !phone.trim()}
                      onPress={() => void startMpesPayment()}
                      style={{
                        minHeight: 50,
                        borderRadius: 13,
                        alignItems: "center",
                        justifyContent: "center",
                        backgroundColor: colors.navy,
                        opacity: checkoutBusy || !phone.trim() ? 0.5 : 1,
                      }}
                    >
                      {checkoutBusy ? (
                        <ActivityIndicator color="#FFFFFF" />
                      ) : (
                        <Text style={{ color: "#FFFFFF", fontSize: 14, fontWeight: "900" }}>
                          PAY {formatAmount(payment.amount, payment.currency)}
                        </Text>
                      )}
                    </Pressable>
                  )}
                </View>
              )}

              {notice ? <Text style={{ color: colors.success, fontSize: 13 }}>{notice}</Text> : null}
              {error ? <Text style={{ color: colors.red, fontSize: 13 }}>{error}</Text> : null}
              <Text style={{ color: colors.textMuted, fontSize: 11, textAlign: "center", lineHeight: 17 }}>
                This screen checks payment and completion automatically. You will be taken to rate your Runner when payment is confirmed and the Runner has submitted completion.
              </Text>
            </ScrollView>

            <View style={{
              minHeight: 54,
              paddingHorizontal: spacing.lg,
              paddingBottom: Math.max(insets.bottom, spacing.md),
              paddingTop: spacing.sm,
              backgroundColor: colors.surface,
              borderTopWidth: 1,
              borderTopColor: colors.border,
              flexDirection: "row",
              justifyContent: "center",
              alignItems: "center",
              gap: spacing.sm,
            }}>
              <ActivityIndicator size="small" color={payment.paymentConfirmed ? colors.success : colors.blue} />
              <Text style={{ color: colors.textMuted, fontSize: 12, fontWeight: "700" }}>
                {data.readyForRating ? "Opening rating…" : "Checking payment and completion"}
              </Text>
            </View>
          </>
        ) : (
          <View style={{ flex: 1, padding: spacing.lg, alignItems: "center", justifyContent: "center", gap: spacing.md }}>
            <Text style={{ color: colors.red, textAlign: "center" }}>
              {error || "Payment details are unavailable."}
            </Text>
            <Pressable onPress={() => void loadPayment(true)} style={{ padding: spacing.md }}>
              <Text style={{ color: colors.blue, fontWeight: "900" }}>TRY AGAIN</Text>
            </Pressable>
          </View>
        )}
      </SafeAreaView>
    </>
  );
}
