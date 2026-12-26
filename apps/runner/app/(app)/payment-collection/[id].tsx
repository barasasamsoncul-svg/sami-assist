
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import {
  SafeAreaView,
  useSafeAreaInsets,
} from "react-native-safe-area-context";

import {
  confirmRunnerCashServicePayment,
  getRunnerServicePayment,
  type RunnerServicePayment,
} from "@/api";
import { useRunnerTheme } from "@/theme";

function formatAmount(amount: number, currency: string) {
  const code = currency.trim().toUpperCase() || "KES";
  const prefix = code === "KES" ? "KSh" : code;

  return `${prefix} ${amount.toLocaleString("en-KE", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export default function RunnerPaymentCollectionScreen() {
  const params = useLocalSearchParams<{ id?: string | string[] }>();
  const jobId = Array.isArray(params.id) ? params.id[0] : params.id;

  const insets = useSafeAreaInsets();
  const { colors } = useRunnerTheme();

  const [payment, setPayment] =
    useState<RunnerServicePayment | null>(null);

  const [loading, setLoading] = useState(true);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState("");
  const completionNavigationRef = useRef(false);

  const loadPayment = useCallback(async (showSpinner = true) => {
    if (!jobId?.trim()) {
      setError("This errand does not have a valid payment reference.");
      setLoading(false);
      return;
    }

    if (showSpinner) setLoading(true);
    setError("");

    try {
      const result = await getRunnerServicePayment(jobId);
      setPayment(result.payment);
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Payment details could not be loaded.",
      );
    } finally {
      if (showSpinner) setLoading(false);
    }
  }, [jobId]);

  useEffect(() => {
    void loadPayment();
  }, [loadPayment]);

  const goBack = useCallback(() => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace("/(app)" as never);
    }
  }, []);

  const confirmPayment = useCallback(async () => {
    if (
      !jobId ||
      !payment ||
      confirming ||
      payment.cashOutstandingAmount <= 0.01 ||
      !(
        (payment.paymentMethod === "cash" && payment.paymentStatus === "unpaid") ||
        (payment.paymentMethod === "in_app" && payment.paymentStatus === "paid")
      )
    ) {
      return;
    }

    setConfirming(true);
    setError("");

    try {
      await confirmRunnerCashServicePayment(jobId);
      completionNavigationRef.current = true;

router.replace({
  pathname: "/(app)/customer-rating/[id]",
  params: {
    id: jobId,
    source: "cash",
  },
} as never);

return;
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Cash payment could not be confirmed.",
      );

      // Reload authoritative payment status. The server may have
      // recorded payment successfully even if the response was lost.
      await loadPayment();
    } finally {
      setConfirming(false);
    }
  }, [jobId, payment, confirming, loadPayment]);

  const isPaid =
    payment?.paymentMethod === "in_app" &&
    payment?.paymentStatus === "paid" &&
    payment?.cashOutstandingAmount <= 0.01;
  const isCashCollected =
    Boolean(payment) &&
    payment!.cashDueAmount > 0 &&
    payment!.cashOutstandingAmount <= 0.01;

  const canCollectCash =
    Boolean(payment) &&
    payment!.cashOutstandingAmount > 0.01 &&
    (
      (payment!.paymentMethod === "cash" && payment!.paymentStatus === "unpaid") ||
      (payment!.paymentMethod === "in_app" && payment!.paymentStatus === "paid")
    );

  const isPending =
    payment?.paymentStatus === "pending" ||
    (
      payment?.paymentMethod === "in_app" &&
      payment?.paymentStatus !== "paid"
    );

  useEffect(() => {
    if (!jobId || completionNavigationRef.current || !(isPaid || isCashCollected)) return;
    completionNavigationRef.current = true;
    router.replace({
      pathname: "/(app)/customer-rating/[id]",
      params: { id: jobId, source: isPaid ? "already_paid" : "cash" },
    } as never);
  }, [jobId, isPaid, isCashCollected]);

  useEffect(() => {
    if (
      !jobId ||
      payment?.paymentMethod !== "in_app" ||
      payment.paymentStatus === "paid" ||
      completionNavigationRef.current
    ) return;

    let disposed = false;
    let inFlight = false;
    const timer = setInterval(() => {
      if (disposed || inFlight) return;
      inFlight = true;
      void loadPayment(false).finally(() => { inFlight = false; });
    }, 3000);

    return () => {
      disposed = true;
      clearInterval(timer);
    };
  }, [jobId, payment?.paymentMethod, payment?.paymentStatus, loadPayment]);

  const isBlocked =
    Boolean(payment) && !isPaid && !isCashCollected && !canCollectCash && !isPending;

  const findBreakdownItem = (keys: string[]) =>
    payment?.extraCharges.find(
      (item) => keys.includes(item.key) && item.amount > 0,
    ) ?? null;

  const errandFare = findBreakdownItem(["errand_fare", "base_fare"]);
  const waitingTime = findBreakdownItem([
    "waiting_time",
    "waiting_time_fee",
    "waiting_time_amount",
  ]);
  const samiPaysYou = findBreakdownItem([
    "sami_pays_you",
    "sami_contribution",
    "platform_contribution",
    "offer",
    "offer_discount",
    "discount",
    "promotion",
  ]);

  // Ordinary errands have no breakdown card. Only waiting time or a
  // SaMi-funded offer/discount makes the payment breakdown relevant.
  const hasPaymentAdjustment =
    Boolean(waitingTime) || Boolean(samiPaysYou);

  const breakdownRows = hasPaymentAdjustment
    ? [errandFare, waitingTime, samiPaysYou].filter(
        (item) => item !== null,
      )
    : [];

  const breakdownLabel = (key: string) => {
    if (
      [
        "waiting_time",
        "waiting_time_fee",
        "waiting_time_amount",
      ].includes(key)
    ) {
      return "Waiting time";
    }

    if (
      [
        "sami_pays_you",
        "sami_contribution",
        "platform_contribution",
        "offer",
        "offer_discount",
        "discount",
        "promotion",
      ].includes(key)
    ) {
      return "SaMi pays you";
    }

    return "Errand fare";
  };

  return (
    <SafeAreaView
      edges={["top", "left", "right", "bottom"]}
      style={[
        styles.safeArea,
        { backgroundColor: colors.paper },
      ]}
    >
      <View
        style={[
          styles.header,
          {
            borderBottomColor: colors.border,
            backgroundColor: colors.surface,
          },
        ]}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Go back"
          onPress={goBack}
          disabled={confirming}
          style={({ pressed }) => [
            styles.backButton,
            {
              backgroundColor: colors.surfaceSunken,
              opacity: pressed ? 0.7 : 1,
            },
          ]}
        >
          <Ionicons
            name="arrow-back"
            size={22}
            color={colors.icon}
          />
        </Pressable>

        <View pointerEvents="none" style={styles.headerCopy}>
          <Text style={[styles.headerTitle, { color: colors.text }]}>
            Confirm payment
          </Text>
        </View>
      </View>

      {loading ? (
        <View style={styles.centerState}>
          <ActivityIndicator size="large" color={colors.blue} />
          <Text style={[styles.stateText, { color: colors.textMuted }]}>
            Loading payment details…
          </Text>
        </View>
      ) : error && !payment ? (
        <View style={styles.centerState}>
          <View style={[styles.stateIcon, { backgroundColor: colors.dangerSoft }]}>
            <Ionicons name="alert-circle-outline" size={30} color={colors.danger} />
          </View>

          <Text style={[styles.stateTitle, { color: colors.text }]}>
            Payment details unavailable
          </Text>

          <Text style={[styles.stateText, { color: colors.textMuted }]}>
            {error}
          </Text>

          <Pressable
            onPress={() => void loadPayment()}
            style={[styles.secondaryButton, { borderColor: colors.border }]}
          >
            <Text style={[styles.secondaryButtonText, { color: colors.text }]}>
              TRY AGAIN
            </Text>
          </Pressable>
        </View>
      ) : payment ? (
        <>
          <ScrollView
            showsVerticalScrollIndicator={false}
            contentContainerStyle={styles.content}
          >
            {isPaid ? (
              <View
                style={[
                  styles.statusBanner,
                  {
                    backgroundColor: colors.successSoft,
                    borderColor: colors.success,
                  },
                ]}
              >
                <Ionicons
                  name="checkmark-circle"
                  size={24}
                  color={colors.success}
                />
                <View style={styles.statusCopy}>
                  <Text style={[styles.statusTitle, { color: colors.success }]}>
                    Payment already received
                  </Text>
                  <Text style={[styles.statusDescription, { color: colors.text }]}>
                    This customer's service fee has already been recorded.
                  </Text>
                </View>
              </View>
            ) : null}
            {isCashCollected ? (
              <View
                style={[
                  styles.statusBanner,
                  {
                    backgroundColor: colors.successSoft,
                    borderColor: colors.success,
                  },
                ]}
              >
                <Ionicons
                  name="checkmark-circle"
                  size={24}
                  color={colors.success}
                />
                <View style={styles.statusCopy}>
                  <Text style={[styles.statusTitle, { color: colors.success }]}>
                    Cash collection already recorded
                  </Text>
                  <Text style={[styles.statusDescription, { color: colors.text }]}>
                    {payment.paymentMethod === "in_app"
                      ? "The original M-PESA payment remains paid. The approved stop charge is separately recorded as cash."
                      : "The cash record is saved. Cash does not change the in-app payment status."}
                  </Text>
                </View>
              </View>
            ) : null}
<View
  style={[
    styles.amountCard,
    {
      backgroundColor: "#07172F",
      borderColor: "#C9A65F",
    },
  ]}
>
  <View style={styles.amountCardAccent} />

  <View
    style={[
      styles.amountIcon,
      {
        backgroundColor: "#D8B66C",
        borderColor: "#F0D99F",
      },
    ]}
  >
    <Ionicons
      name="wallet-outline"
      size={29}
      color="#07172F"
    />
  </View>

  <Text
    style={[
      styles.amountLabel,
      { color: "#E5D1A0" },
    ]}
  >
    {isCashCollected ? "CASH ALREADY COLLECTED" : payment.paymentMethod === "in_app" ? "APPROVED STOP CHARGE · CASH DUE" : "AMOUNT TO COLLECT"}
  </Text>

  <Text
    style={[
      styles.amountValue,
      { color: "#FFFFFF" },
    ]}
  >
    {formatAmount(payment.amount, payment.currency)}
  </Text>
</View>

            {breakdownRows.length > 0 ? (
              <View
                style={[
                  styles.breakdownCard,
                  {
                    backgroundColor: colors.surface,
                    borderColor: colors.border,
                  },
                ]}
              >
                <Text style={[styles.sectionTitle, { color: colors.text }]}>
                  PAYMENT BREAKDOWN
                </Text>

                {breakdownRows.map((item) => (
                  <View key={item.key} style={styles.breakdownRow}>
                    <Text style={[styles.breakdownLabel, { color: colors.textMuted }]}>
                      {breakdownLabel(item.key)}
                    </Text>

                    <Text
                      style={[
                        styles.breakdownAmount,
                        {
                          color:
                            item === samiPaysYou
                              ? colors.success
                              : colors.text,
                        },
                      ]}
                    >
                      {formatAmount(item.amount, payment.currency)}
                    </Text>
                  </View>
                ))}
              </View>
            ) : null}

            {isPending ? (
              <View
                style={[
                  styles.statusBanner,
                  {
                    backgroundColor: colors.warningSoft,
                    borderColor: colors.warning,
                  },
                ]}
              >
                <Ionicons
                  name="time-outline"
                  size={23}
                  color={colors.warning}
                />

                <View style={styles.statusCopy}>
                  <Text style={[styles.statusTitle, { color: colors.warning }]}>
                    Payment not confirmed
                  </Text>

                  <Text style={[styles.statusDescription, { color: colors.text }]}>
                    The customer's in-app payment is still awaiting confirmation.
                    Do not record it as cash.
                  </Text>
                </View>
              </View>
            ) : null}

            {error && payment ? (
              <Text style={[styles.errorText, { color: colors.danger }]}>
                {error}
              </Text>
            ) : null}
          </ScrollView>

          <View
            style={[
              styles.footer,
              {
                backgroundColor: colors.surface,
                borderTopColor: colors.border,
                paddingBottom: Math.max(insets.bottom, 12),
              },
            ]}
          >
            {canCollectCash ? (
              <Pressable
                accessibilityRole="button"
                disabled={confirming}
                onPress={() => void confirmPayment()}
                style={({ pressed }) => [
                  styles.primaryButton,
                  {
                    backgroundColor: colors.brand,
                    opacity: confirming || pressed ? 0.75 : 1,
                  },
                ]}
              >
                {confirming ? (
                  <ActivityIndicator color="#FFFFFF" />
                ) : (
                  <>
                    <Text style={styles.primaryButtonText}>
                      CONFIRM
                    </Text>
                  </>
                )}
              </Pressable>
            ) : isPaid || isCashCollected ? (
              <Pressable
                onPress={() => {
  if (!jobId || completionNavigationRef.current) return;
  completionNavigationRef.current = true;

  router.replace({
    pathname: "/(app)/customer-rating/[id]",
    params: {
      id: jobId,
      source: isPaid ? "already_paid" : "cash",
    },
  } as never);
}}
                style={[
                  styles.primaryButton,
                  { backgroundColor: colors.brand },
                ]}
              >
                <Text style={styles.primaryButtonText}>
                  CONTINUE TO RATING
                </Text>
              </Pressable>
            ) : (
              <Pressable
                disabled={loading}
                onPress={() => void loadPayment()}
                style={[
                  styles.secondaryButton,
                  { borderColor: colors.border },
                ]}
              >
                <Text style={[styles.secondaryButtonText, { color: colors.text }]}>
                  CHECK PAYMENT STATUS
                </Text>
              </Pressable>
            )}

            {canCollectCash ? (
              <Text style={[styles.footerHint, { color: colors.textMuted }]}>
                {payment?.paymentMethod === "in_app"
                  ? "The original M-PESA payment is already paid. Collect only the approved additional-stop charge in cash."
                  : "Only confirm after you have received the cash."}
              </Text>
            ) : isPaid || isCashCollected ? (
              <Text style={[styles.footerHint, { color: colors.textMuted }]}>
                {isCashCollected
                  ? "Cash collection has been recorded successfully."
                  : "In-app payment has been confirmed successfully."}
              </Text>
            ) : isBlocked ? (
              <Text style={[styles.footerHint, { color: colors.danger }]}>
                This payment cannot currently be collected.
              </Text>
            ) : null}
          </View>
        </>
      ) : null}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
  },
 header: {
  height: 76,
  paddingHorizontal: 16,
  flexDirection: "row",
  alignItems: "center",
  justifyContent: "center",
  position: "relative",
  borderBottomWidth: StyleSheet.hairlineWidth,
},

backButton: {
  position: "absolute",
  left: 16,
  top: 16,
  zIndex: 2,
  width: 44,
  height: 44,
  borderRadius: 13,
  alignItems: "center",
  justifyContent: "center",
},

headerCopy: {
  position: "absolute",
  left: 0,
  right: 0,
  top: 0,
  bottom: 0,
  alignItems: "center",
  justifyContent: "center",
},

headerTitle: {
  fontSize: 18,
  fontWeight: "900",
  textAlign: "center",
},
  content: {
    flexGrow: 1,
    padding: 20,
    gap: 18,
  },
  amountCard: {
  position: "relative",
  alignItems: "center",
  justifyContent: "center",
  minHeight: 235,
  borderRadius: 26,
  borderWidth: 1.2,
  paddingHorizontal: 24,
  paddingTop: 29,
  paddingBottom: 32,

  shadowColor: "#020817",
  shadowOffset: { width: 0, height: 12 },
  shadowOpacity: 0.28,
  shadowRadius: 22,
  elevation: 12,
},

amountCardAccent: {
  width: 54,
  height: 4,
  borderRadius: 4,
  backgroundColor: "#D8B66C",
  marginBottom: 23,
},

amountIcon: {
  width: 62,
  height: 62,
  borderRadius: 21,
  borderWidth: 1,
  alignItems: "center",
  justifyContent: "center",
  marginBottom: 21,
},

amountLabel: {
  fontSize: 11,
  fontWeight: "900",
  letterSpacing: 1.5,
},

amountValue: {
  fontSize: 38,
  lineHeight: 49,
  fontWeight: "900",
  fontVariant: ["tabular-nums"],
  textAlign: "center",
  letterSpacing: -0.8,
  marginTop: 10,
},
  breakdownCard: {
    borderRadius: 17,
    borderWidth: 1,
    padding: 17,
    gap: 15,
  },
  sectionTitle: {
    fontSize: 11,
    fontWeight: "900",
    letterSpacing: 0.9,
  },
  breakdownRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  breakdownLabel: {
    fontSize: 14,
    fontWeight: "600",
  },
  breakdownAmount: {
    fontSize: 14,
    fontWeight: "800",
    fontVariant: ["tabular-nums"],
  },
  statusBanner: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 11,
    borderRadius: 14,
    borderWidth: 1,
    padding: 14,
  },
  statusCopy: {
    flex: 1,
    gap: 4,
  },
  statusTitle: {
    fontSize: 14,
    fontWeight: "900",
  },
  statusDescription: {
    fontSize: 13,
    lineHeight: 19,
    fontWeight: "600",
  },
  footer: {
    paddingHorizontal: 20,
    paddingTop: 15,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: 11,
  },
  primaryButton: {
    minHeight: 58,
    borderRadius: 15,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    paddingHorizontal: 15,
  },
  primaryButtonText: {
    color: "#FFFFFF",
    fontSize: 13,
    fontWeight: "900",
    letterSpacing: 0.35,
  },
  secondaryButton: {
    minHeight: 52,
    borderRadius: 14,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 15,
  },
  secondaryButtonText: {
    fontSize: 13,
    fontWeight: "900",
    letterSpacing: 0.4,
  },
  footerHint: {
    fontSize: 12,
    fontWeight: "600",
    textAlign: "center",
  },
  centerState: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 28,
    gap: 13,
  },
  stateIcon: {
    width: 58,
    height: 58,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
  },
  stateTitle: {
    fontSize: 18,
    fontWeight: "900",
    textAlign: "center",
  },
  stateText: {
    fontSize: 14,
    lineHeight: 21,
    textAlign: "center",
  },
  errorText: {
    fontSize: 13,
    lineHeight: 19,
    fontWeight: "700",
  },
});
