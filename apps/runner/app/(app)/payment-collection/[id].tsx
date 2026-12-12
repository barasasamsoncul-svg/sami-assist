
import { useCallback, useEffect, useState } from "react";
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

  const loadPayment = useCallback(async () => {
    if (!jobId?.trim()) {
      setError("This errand does not have a valid payment reference.");
      setLoading(false);
      return;
    }

    setLoading(true);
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
      setLoading(false);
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
      payment.paymentStatus !== "unpaid" ||
      payment.paymentMethod !== "cash" ||
      confirming
    ) {
      return;
    }

    setConfirming(true);
    setError("");

    try {
      await confirmRunnerCashServicePayment(jobId);

      setPayment((current) =>
        current
          ? {
              ...current,
              paymentStatus: "paid",
            }
          : current,
      );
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

  const isPaid = payment?.paymentStatus === "paid";

  const canCollectCash =
    payment?.paymentStatus === "unpaid" &&
    payment?.paymentMethod === "cash";

  const isPending =
    payment?.paymentStatus === "pending" ||
    (
      payment?.paymentMethod === "in_app" &&
      payment?.paymentStatus !== "paid"
    );

  const isBlocked =
    Boolean(payment) && !isPaid && !canCollectCash && !isPending;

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

        <View style={styles.headerCopy}>
          <Text style={[styles.headerTitle, { color: colors.text }]}>
            Payment collection
          </Text>

          <Text style={[styles.headerSubtitle, { color: colors.textMuted }]}>
            {payment?.publicCode
              ? `ERRAND ${payment.publicCode}`
              : "Complete the payment step"}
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

            <View
              style={[
                styles.amountCard,
                {
                  backgroundColor: colors.surface,
                  borderColor: colors.border,
                },
              ]}
            >
              <View
                style={[
                  styles.amountIcon,
                  { backgroundColor: colors.blueSoft },
                ]}
              >
                <Ionicons
                  name="wallet-outline"
                  size={29}
                  color={colors.blue}
                />
              </View>

              <Text style={[styles.amountLabel, { color: colors.textMuted }]}>
                AMOUNT TO COLLECT
              </Text>

              <Text style={[styles.amountValue, { color: colors.text }]}>
                {formatAmount(payment.amount, payment.currency)}
              </Text>

              <Text style={[styles.amountDescription, { color: colors.textMuted }]}>
                SaMi service fee
              </Text>
            </View>

            {payment.extraCharges.length > 0 ? (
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
                  INCLUDED CHARGES
                </Text>

                {payment.extraCharges.map((item) => (
                  <View key={item.key} style={styles.breakdownRow}>
                    <Text style={[styles.breakdownLabel, { color: colors.textMuted }]}>
                      {item.label}
                    </Text>

                    <Text style={[styles.breakdownAmount, { color: colors.text }]}>
                      {formatAmount(item.amount, payment.currency)}
                    </Text>
                  </View>
                ))}

                <View style={[styles.breakdownFootnote, { borderTopColor: colors.divider }]}>
                  <Text style={[styles.footnoteText, { color: colors.textMuted }]}>
                    These charges are already included in the amount above.
                    Do not add them again.
                  </Text>
                </View>
              </View>
            ) : null}

            <View
              style={[
                styles.infoCard,
                {
                  backgroundColor: colors.blueSoft,
                  borderColor: colors.border,
                },
              ]}
            >
              <Ionicons
                name="information-circle-outline"
                size={21}
                color={colors.blue}
              />

              <Text style={[styles.infoText, { color: colors.text }]}>
                This is the service-fee amount shown to the customer.
                Seller or goods payments are separate.
              </Text>
            </View>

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
                    <Ionicons
                      name="checkmark-circle-outline"
                      size={22}
                      color="#FFFFFF"
                    />
                    <Text style={styles.primaryButtonText}>
                      CONFIRM PAYMENT RECEIVED
                    </Text>
                  </>
                )}
              </Pressable>
            ) : isPaid ? (
              <Pressable
                onPress={goBack}
                style={[
                  styles.primaryButton,
                  { backgroundColor: colors.brand },
                ]}
              >
                <Text style={styles.primaryButtonText}>
                  RETURN TO ERRAND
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
                Confirm only after receiving the cash.
              </Text>
            ) : isPaid ? (
              <Text style={[styles.footerHint, { color: colors.textMuted }]}>
                Payment has been saved successfully.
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
    minHeight: 76,
    paddingHorizontal: 16,
    paddingVertical: 10,
    flexDirection: "row",
    alignItems: "center",
    gap: 13,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  backButton: {
    width: 44,
    height: 44,
    borderRadius: 13,
    alignItems: "center",
    justifyContent: "center",
  },
  headerCopy: {
    flex: 1,
    gap: 3,
  },
  headerTitle: {
    fontSize: 18,
    fontWeight: "900",
  },
  headerSubtitle: {
    fontSize: 12,
    fontWeight: "700",
  },
  content: {
    flexGrow: 1,
    padding: 20,
    gap: 18,
  },
  amountCard: {
    alignItems: "center",
    borderRadius: 22,
    borderWidth: 1,
    paddingHorizontal: 20,
    paddingTop: 27,
    paddingBottom: 30,
  },
  amountIcon: {
    width: 60,
    height: 60,
    borderRadius: 19,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 22,
  },
  amountLabel: {
    fontSize: 11,
    fontWeight: "900",
    letterSpacing: 1.1,
  },
  amountValue: {
    fontSize: 36,
    lineHeight: 46,
    fontWeight: "900",
    fontVariant: ["tabular-nums"],
    textAlign: "center",
    marginTop: 8,
  },
  amountDescription: {
    fontSize: 13,
    fontWeight: "600",
    marginTop: 5,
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
  breakdownFootnote: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 12,
  },
  footnoteText: {
    fontSize: 12,
    lineHeight: 18,
  },
  infoCard: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 11,
    borderRadius: 14,
    borderWidth: 1,
    padding: 14,
  },
  infoText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 20,
    fontWeight: "600",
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
