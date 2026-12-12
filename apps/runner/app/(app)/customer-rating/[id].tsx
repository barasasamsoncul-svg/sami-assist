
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

const RATING_LABELS: Record<number, string> = {
  1: "Very poor",
  2: "Poor",
  3: "Fair",
  4: "Good",
  5: "Excellent",
};

export default function RunnerCustomerRatingScreen() {
  const params = useLocalSearchParams<{ id?: string | string[] }>();
  const jobId = Array.isArray(params.id) ? params.id[0] : params.id;

  const insets = useSafeAreaInsets();
  const { colors } = useRunnerTheme();

  const [rating, setRating] = useState(5);
  const [reasons, setReasons] = useState<RunnerCustomerRatingReason[]>([]);
  const [selectedReasonId, setSelectedReasonId] = useState<string | null>(null);

  const [loadingReasons, setLoadingReasons] = useState(true);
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
    void loadReasons();
  }, [loadReasons]);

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

  const selectedReason = reasons.find(
    (reason) => reason.id === selectedReasonId,
  );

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
        <View
          style={[
            styles.header,
            {
              backgroundColor: colors.surface,
              borderBottomColor: colors.border,
            },
          ]}
        >
          <View style={styles.headerIcon}>
            <Ionicons
              name="star"
              size={20}
              color="#D8B66C"
            />
          </View>

          <View style={styles.headerCopy}>
            <Text style={[styles.headerTitle, { color: colors.text }]}>
              Rate customer
            </Text>

            <Text style={[styles.headerSubtitle, { color: colors.textMuted }]}>
              Final step before submitting completion
            </Text>
          </View>
        </View>

        <ScrollView
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={styles.content}
        >
          <View
            style={[
              styles.paymentNotice,
              {
                backgroundColor: colors.successSoft,
                borderColor: colors.success,
              },
            ]}
          >
            <View style={styles.noticeIcon}>
              <Ionicons
                name="checkmark-circle"
                size={23}
                color={colors.success}
              />
            </View>

            <View style={styles.noticeCopy}>
              <Text style={[styles.noticeTitle, { color: colors.success }]}>
                Customer payment confirmed
              </Text>

              <Text style={[styles.noticeDescription, { color: colors.text }]}>
                Do not collect payment again. The customer has already paid.
                Please rate the customer to finish this errand.
              </Text>
            </View>
          </View>

          <View
            style={[
              styles.ratingCard,
              {
                backgroundColor: colors.surface,
                borderColor: colors.border,
              },
            ]}
          >
            <Text style={[styles.eyebrow, { color: colors.textMuted }]}>
              CUSTOMER EXPERIENCE
            </Text>

            <Text style={[styles.question, { color: colors.text }]}>
              How was your customer?
            </Text>

            <Text style={[styles.description, { color: colors.textMuted }]}>
              Your feedback helps SaMi maintain a reliable errand service.
            </Text>

            <View style={styles.starsRow}>
              {[1, 2, 3, 4, 5].map((value) => {
                const active = value <= rating;

                return (
                  <Pressable
                    key={value}
                    accessibilityRole="button"
                    accessibilityLabel={`Rate ${value} out of 5 stars`}
                    accessibilityState={{ selected: rating === value }}
                    disabled={submitting}
                    onPress={() => chooseRating(value)}
                    style={({ pressed }) => [
                      styles.starButton,
                      {
                        backgroundColor: active
                          ? "#F8EBCB"
                          : colors.surfaceSunken,
                        borderColor: active
                          ? "#D8B66C"
                          : colors.border,
                        opacity: pressed ? 0.72 : 1,
                      },
                    ]}
                  >
                    <Ionicons
                      name={active ? "star" : "star-outline"}
                      size={29}
                      color={active ? "#A87920" : colors.iconMuted}
                    />
                  </Pressable>
                );
              })}
            </View>

            <View
              style={[
                styles.ratingValue,
                { backgroundColor: colors.surfaceSunken },
              ]}
            >
              <Text style={[styles.ratingNumber, { color: colors.text }]}>
                {rating}.0
              </Text>

              <Text style={[styles.ratingLabel, { color: colors.textMuted }]}>
                {RATING_LABELS[rating]}
              </Text>
            </View>
          </View>

          {requiresReason ? (
            <View
              style={[
                styles.reasonCard,
                {
                  backgroundColor: colors.surface,
                  borderColor: colors.border,
                },
              ]}
            >
              <View style={styles.reasonHeading}>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.reasonTitle, { color: colors.text }]}>
                    What went wrong?
                  </Text>

                  <Text style={[styles.reasonSubtitle, { color: colors.textMuted }]}>
                    Select one reason to support your rating.
                  </Text>
                </View>

                <View style={styles.requiredBadge}>
                  <Text style={styles.requiredText}>REQUIRED</Text>
                </View>
              </View>

              {loadingReasons ? (
                <View style={styles.loadingReasons}>
                  <ActivityIndicator
                    size="small"
                    color={colors.blue}
                  />
                  <Text style={[styles.description, { color: colors.textMuted }]}>
                    Loading available reasons…
                  </Text>
                </View>
              ) : error && reasons.length === 0 ? (
                <View style={styles.reasonError}>
                  <Text style={[styles.description, { color: colors.danger }]}>
                    {error}
                  </Text>

                  <Pressable
                    onPress={() => void loadReasons()}
                    style={[
                      styles.retryButton,
                      { borderColor: colors.border },
                    ]}
                  >
                    <Text style={[styles.retryText, { color: colors.text }]}>
                      TRY AGAIN
                    </Text>
                  </Pressable>
                </View>
              ) : reasons.length === 0 ? (
                <Text style={[styles.description, { color: colors.textMuted }]}>
                  No active rating reasons are available. Please try again later.
                </Text>
              ) : (
                <View style={styles.reasonsList}>
                  {reasons.map((reason) => {
                    const selected = selectedReasonId === reason.id;

                    return (
                      <Pressable
                        key={reason.id}
                        accessibilityRole="radio"
                        accessibilityState={{ checked: selected }}
                        disabled={submitting}
                        onPress={() => chooseReason(reason.id)}
                        style={({ pressed }) => [
                          styles.reasonOption,
                          {
                            backgroundColor: selected
                              ? colors.surfaceSelected
                              : colors.surface,
                            borderColor: selected
                              ? colors.blue
                              : colors.border,
                            opacity: pressed ? 0.75 : 1,
                          },
                        ]}
                      >
                        <View
                          style={[
                            styles.radioOuter,
                            {
                              borderColor: selected
                                ? colors.blue
                                : colors.borderStrong,
                            },
                          ]}
                        >
                          {selected ? (
                            <View
                              style={[
                                styles.radioInner,
                                { backgroundColor: colors.blue },
                              ]}
                            />
                          ) : null}
                        </View>

                        <Text
                          style={[
                            styles.reasonLabel,
                            {
                              color: selected ? colors.text : colors.textMuted,
                            },
                          ]}
                        >
                          {reason.label}
                        </Text>

                        {selected ? (
                          <Ionicons
                            name="checkmark-circle"
                            size={19}
                            color={colors.blue}
                          />
                        ) : null}
                      </Pressable>
                    );
                  })}
                </View>
              )}
            </View>
          ) : (
            <View
              style={[
                styles.positiveNotice,
                {
                  backgroundColor: colors.successSoft,
                  borderColor: colors.success,
                },
              ]}
            >
              <Ionicons
                name="checkmark-circle-outline"
                size={21}
                color={colors.success}
              />
              <Text style={[styles.positiveText, { color: colors.text }]}>
                No additional explanation is required for this rating.
              </Text>
            </View>
          )}

          {error && !(requiresReason && reasons.length === 0) ? (
            <View
              style={[
                styles.errorBox,
                {
                  backgroundColor: colors.dangerSoft,
                  borderColor: colors.danger,
                },
              ]}
            >
              <Ionicons
                name="alert-circle-outline"
                size={20}
                color={colors.danger}
              />
              <Text style={[styles.errorText, { color: colors.danger }]}>
                {error}
              </Text>
            </View>
          ) : null}

          <View style={{ height: 12 }} />
        </ScrollView>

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
          {requiresReason && !selectedReason && !loadingReasons ? (
            <Text style={[styles.footerHint, { color: colors.textMuted }]}>
              Select a reason before submitting your rating.
            </Text>
          ) : null}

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
              <>
                <Text style={styles.submitText}>
                  CONFIRM RATING
                </Text>

                <Ionicons
                  name="arrow-forward"
                  size={19}
                  color="#FFFFFF"
                />
              </>
            )}
          </Pressable>

          <Text style={[styles.footerCaption, { color: colors.textMuted }]}>
            Your rating will be saved with this errand.
          </Text>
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
    minHeight: 76,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 20,
    gap: 13,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerIcon: {
    width: 42,
    height: 42,
    borderRadius: 14,
    backgroundColor: "#F8EBCB",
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
    fontWeight: "600",
  },
  content: {
    padding: 19,
    gap: 17,
  },
  paymentNotice: {
    flexDirection: "row",
    alignItems: "flex-start",
    padding: 15,
    borderRadius: 17,
    borderWidth: 1,
    gap: 11,
  },
  noticeIcon: {
    paddingTop: 1,
  },
  noticeCopy: {
    flex: 1,
    gap: 5,
  },
  noticeTitle: {
    fontSize: 14,
    fontWeight: "900",
  },
  noticeDescription: {
    fontSize: 13,
    lineHeight: 19,
    fontWeight: "600",
  },
  ratingCard: {
    borderWidth: 1,
    borderRadius: 22,
    padding: 20,
    alignItems: "center",
  },
  eyebrow: {
    fontSize: 10,
    fontWeight: "900",
    letterSpacing: 1.4,
  },
  question: {
    fontSize: 22,
    fontWeight: "900",
    textAlign: "center",
    marginTop: 10,
  },
  description: {
    fontSize: 13,
    lineHeight: 19,
    textAlign: "center",
    fontWeight: "600",
    marginTop: 6,
  },
  starsRow: {
    flexDirection: "row",
    justifyContent: "center",
    gap: 9,
    marginTop: 24,
  },
  starButton: {
    width: 51,
    height: 51,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
  },
  ratingValue: {
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
    borderRadius: 30,
    paddingHorizontal: 17,
    paddingVertical: 9,
    marginTop: 21,
  },
  ratingNumber: {
    fontSize: 17,
    fontWeight: "900",
    fontVariant: ["tabular-nums"],
  },
  ratingLabel: {
    fontSize: 13,
    fontWeight: "800",
  },
  reasonCard: {
    borderRadius: 19,
    borderWidth: 1,
    padding: 17,
    gap: 16,
  },
  reasonHeading: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  reasonTitle: {
    fontSize: 17,
    fontWeight: "900",
  },
  reasonSubtitle: {
    fontSize: 12,
    lineHeight: 18,
    fontWeight: "600",
    marginTop: 4,
  },
  requiredBadge: {
    backgroundColor: "#FDECEC",
    paddingHorizontal: 9,
    paddingVertical: 6,
    borderRadius: 7,
  },
  requiredText: {
    color: "#A61F18",
    fontSize: 9,
    fontWeight: "900",
    letterSpacing: 0.6,
  },
  loadingReasons: {
    minHeight: 65,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
  },
  reasonError: {
    alignItems: "center",
    gap: 12,
  },
  retryButton: {
    borderWidth: 1,
    borderRadius: 11,
    paddingHorizontal: 18,
    paddingVertical: 11,
  },
  retryText: {
    fontSize: 11,
    fontWeight: "900",
  },
  reasonsList: {
    gap: 10,
  },
  reasonOption: {
    minHeight: 53,
    borderWidth: 1,
    borderRadius: 13,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 13,
    gap: 11,
  },
  radioOuter: {
    width: 19,
    height: 19,
    borderWidth: 1.5,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  radioInner: {
    width: 9,
    height: 9,
    borderRadius: 5,
  },
  reasonLabel: {
    flex: 1,
    fontSize: 13,
    fontWeight: "700",
  },
  positiveNotice: {
    flexDirection: "row",
    alignItems: "center",
    borderWidth: 1,
    borderRadius: 15,
    padding: 14,
    gap: 10,
  },
  positiveText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 19,
    fontWeight: "600",
  },
  errorBox: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 9,
    padding: 13,
    borderRadius: 13,
    borderWidth: 1,
  },
  errorText: {
    flex: 1,
    fontSize: 12,
    lineHeight: 18,
    fontWeight: "700",
  },
  footer: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 19,
    paddingTop: 14,
    gap: 9,
  },
  footerHint: {
    fontSize: 11,
    textAlign: "center",
    fontWeight: "600",
  },
  submitButton: {
    minHeight: 57,
    borderRadius: 15,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 11,
    paddingHorizontal: 18,
  },
  submitText: {
    color: "#FFFFFF",
    fontSize: 13,
    fontWeight: "900",
    letterSpacing: 0.6,
  },
  footerCaption: {
    fontSize: 11,
    textAlign: "center",
    fontWeight: "600",
  },
});
