
import { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  BackHandler,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import {
  router,
  Stack,
  useFocusEffect,
  useLocalSearchParams,
} from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import {
  SafeAreaView,
  useSafeAreaInsets,
} from "react-native-safe-area-context";

import {
  apiRequest,
  getRunnerCustomerRatingReasons,
  type RunnerCustomerRatingReason,
} from "@/api";
import { useRunnerTheme } from "@/theme";

export default function RunnerCustomerRatingScreen() {
  const params = useLocalSearchParams<{
  id?: string | string[];
  source?: string | string[];
}>();

const jobId = Array.isArray(params.id) ? params.id[0] : params.id;

const ratingSource = Array.isArray(params.source)
  ? params.source[0]
  : params.source;

const showAlreadyPaidNotice = ratingSource === "already_paid";

  const insets = useSafeAreaInsets();
  const { colors } = useRunnerTheme();

  const [rating, setRating] = useState(5);
  const [reasons, setReasons] = useState<RunnerCustomerRatingReason[]>([]);
  const [selectedReasonId, setSelectedReasonId] = useState<string | null>(null);

  const [loadingReasons, setLoadingReasons] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  const requiresReason = rating <= 3;

  // Prevent Android hardware Back while this screen is active.
  useFocusEffect(
    useCallback(() => {
      const subscription = BackHandler.addEventListener(
        "hardwareBackPress",
        () => true,
      );

      return () => subscription.remove();
    }, []),
  );

  const loadReasons = useCallback(async () => {
    if (!jobId?.trim()) {
      setError("This errand has an invalid reference.");
      setLoadingReasons(false);
      return;
    }

    setLoadingReasons(true);
    setError("");

    try {
      const result = await getRunnerCustomerRatingReasons();
      setReasons(result);
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Rating reasons could not be loaded.",
      );
    } finally {
      setLoadingReasons(false);
    }
  }, [jobId]);

useEffect(() => {
  if (requiresReason) {
    void loadReasons();
  }
}, [requiresReason, loadReasons]);

  const chooseRating = (value: number) => {
    if (submitting) return;

    setRating(value);
    setSelectedReasonId(null);
    setError("");
  };

  const chooseReason = (reasonId: string) => {
    if (submitting) return;

    setSelectedReasonId(reasonId);
    setError("");
  };

  const canSubmit =
    Boolean(jobId?.trim()) &&
    !submitting &&
    (!requiresReason ||
      (!loadingReasons && Boolean(selectedReasonId)));

  const submitRating = useCallback(async () => {
    if (!jobId?.trim() || !canSubmit) return;

    setSubmitting(true);
    setError("");

    try {
      await apiRequest(
        `/api/runner/jobs/${encodeURIComponent(jobId)}/status`,
        {
          method: "POST",
          body: {
            action: "submit_completion",
            rating: {
              score: rating,
              reasonId: requiresReason ? selectedReasonId : null,
            },
          },
        },
      );

      // Leave the rating screen only after the server confirms success.
      router.replace("/(app)" as never);
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Your rating could not be submitted. Please try again.",
      );
    } finally {
      setSubmitting(false);
    }
  }, [jobId, canSubmit, rating, requiresReason, selectedReasonId]);

return (
  <>
    <Stack.Screen
      options={{
        headerShown: false,
        gestureEnabled: false,
      }}
    />

    <SafeAreaView
      edges={["top", "left", "right"]}
      style={[
        styles.safeArea,
        { backgroundColor: colors.paper },
      ]}
    >
      {/* HEADER */}
      <View
        style={[
          styles.header,
          {
            backgroundColor: colors.surface,
            borderBottomColor: colors.border,
          },
        ]}
      >
        <Text style={[styles.headerTitle, { color: colors.text }]}>
          Rate your customer
        </Text>
      </View>

      <ScrollView
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.content}
      >
        {/* Only shown when entering directly from an already-paid errand. */}
        {showAlreadyPaidNotice ? (
          <View
            style={[
              styles.paymentNotice,
              {
                backgroundColor: colors.successSoft,
                borderColor: colors.success,
              },
            ]}
          >
            <Text style={[styles.paymentNoticeText, { color: colors.text }]}>
              Already paid. Do not collect payment.
            </Text>
          </View>
        ) : null}

        {/* FIVE HORIZONTAL STARS */}
        <View style={styles.starsRow}>
          {[1, 2, 3, 4, 5].map((value) => {
            const active = value <= rating;

            return (
              <Pressable
                key={value}
                accessibilityRole="button"
                accessibilityLabel={`${value} stars`}
                accessibilityState={{ selected: rating === value }}
                disabled={submitting}
                onPress={() => chooseRating(value)}
                style={({ pressed }) => [
                  styles.starButton,
                  { opacity: pressed ? 0.65 : 1 },
                ]}
              >
                <Ionicons
                  name={active ? "star" : "star-outline"}
                  size={38}
                  color={active ? "#D8B66C" : colors.iconMuted}
                />
              </Pressable>
            );
          })}
        </View>

        {/* REASONS: ONLY FOR RATINGS 1, 2 OR 3 */}
        {requiresReason ? (
          <View style={styles.reasonsList}>
            {loadingReasons ? (
              <ActivityIndicator
                size="small"
                color={colors.blue}
              />
            ) : reasons.length > 0 ? (
              reasons.map((reason) => {
                const selected = selectedReasonId === reason.id;

                return (
                  <Pressable
                    key={reason.id}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: selected }}
                    disabled={submitting}
                    onPress={() => chooseReason(reason.id)}
                    style={[
                      styles.reasonOption,
                      {
                        backgroundColor: selected
                          ? colors.surfaceSelected
                          : colors.surface,
                        borderColor: selected
                          ? colors.blue
                          : colors.border,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.reasonLabel,
                        { color: colors.text },
                      ]}
                    >
                      {reason.label}
                    </Text>

                    <Ionicons
                      name={
                        selected
                          ? "radio-button-on"
                          : "radio-button-off"
                      }
                      size={21}
                      color={
                        selected
                          ? colors.blue
                          : colors.iconMuted
                      }
                    />
                  </Pressable>
                );
              })
            ) : (
              <View style={styles.reasonError}>
                <Text style={[styles.errorText, { color: colors.danger }]}>
                  {error || "No active rating reasons are available."}
                </Text>

                <Pressable
                  onPress={() => void loadReasons()}
                  disabled={loadingReasons}
                  style={[
                    styles.retryButton,
                    { borderColor: colors.border },
                  ]}
                >
                  <Text style={[styles.retryText, { color: colors.text }]}>
                    RETRY
                  </Text>
                </Pressable>
              </View>
            )}
          </View>
        ) : null}

        {/* SUBMISSION ERRORS */}
        {error && (!requiresReason || reasons.length > 0) ? (
          <Text style={[styles.errorText, { color: colors.danger }]}>
            {error}
          </Text>
        ) : null}
      </ScrollView>

      {/* FIXED CONFIRM BUTTON */}
      <View
        style={[
          styles.footer,
          {
            backgroundColor: colors.surface,
            borderTopColor: colors.border,
            paddingBottom: Math.max(insets.bottom, 14),
          },
        ]}
      >
        <Pressable
          accessibilityRole="button"
          disabled={!canSubmit}
          onPress={() => void submitRating()}
          style={({ pressed }) => [
            styles.submitButton,
            {
              backgroundColor: colors.brand,
              opacity: !canSubmit || pressed ? 0.65 : 1,
            },
          ]}
        >
          {submitting ? (
            <ActivityIndicator color="#FFFFFF" />
          ) : (
            <Text style={styles.submitText}>
              CONFIRM
            </Text>
          )}
        </Pressable>
      </View>
      </SafeAreaView>
  </>
);
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
  },

  header: {
    height: 66,
    alignItems: "center",
    justifyContent: "center",
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 18,
  },

  headerTitle: {
    fontSize: 19,
    fontWeight: "900",
  },

  content: {
    flexGrow: 1,
    paddingHorizontal: 18,
    paddingTop: 35,
    paddingBottom: 24,
    gap: 26,
  },

  paymentNotice: {
    paddingHorizontal: 14,
    paddingVertical: 13,
    borderRadius: 12,
    borderWidth: 1,
  },

  paymentNoticeText: {
    fontSize: 13,
    fontWeight: "800",
    textAlign: "center",
  },

  starsRow: {
    flexDirection: "row",
    justifyContent: "center",
    alignItems: "center",
    gap: 18,
  },

  starButton: {
    width: 43,
    height: 52,
    alignItems: "center",
    justifyContent: "center",
  },

  reasonsList: {
    gap: 10,
  },

  reasonOption: {
    minHeight: 52,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 15,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },

  reasonLabel: {
    flex: 1,
    fontSize: 14,
    fontWeight: "700",
  },

  reasonError: {
    alignItems: "center",
    gap: 12,
    paddingVertical: 12,
  },

  retryButton: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 20,
    paddingVertical: 10,
  },

  retryText: {
    fontSize: 11,
    fontWeight: "900",
  },

  errorText: {
    fontSize: 12,
    lineHeight: 18,
    fontWeight: "700",
    textAlign: "center",
  },

  footer: {
    paddingHorizontal: 18,
    paddingTop: 13,
    borderTopWidth: StyleSheet.hairlineWidth,
  },

  submitButton: {
    minHeight: 56,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
  },

  submitText: {
    color: "#FFFFFF",
    fontSize: 14,
    fontWeight: "900",
    letterSpacing: 0.5,
  },
});