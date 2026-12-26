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

type RatingReason = { id: string; label: string; sort_order: number };
type RatingResponse = {
  canRate: boolean;
  alreadyRated: boolean;
  rating: { score: number; reason: string | null; comment: string | null } | null;
  reasons: RatingReason[];
  paymentConfirmed: boolean;
  customerStatus: string;
  runnerStatus: string;
};

function goHome() {
  router.dismissAll();
  router.replace("/(app)" as never);
}

export default function CustomerRunnerRatingScreen() {
  const params = useLocalSearchParams<{ id?: string | string[] }>();
  const errandId = Array.isArray(params.id) ? params.id[0] : params.id;
  const { colors, spacing } = useSaMiTheme();
  const insets = useSafeAreaInsets();

  const [ratingData, setRatingData] = useState<RatingResponse | null>(null);
  const [score, setScore] = useState(0);
  const [reasonId, setReasonId] = useState<string | null>(null);
  const [comment, setComment] = useState("");
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const requestInFlightRef = useRef(false);
  const navigationRef = useRef(false);

  const loadRating = useCallback(async (showSpinner = false) => {
    if (!errandId || requestInFlightRef.current) return;
    requestInFlightRef.current = true;
    if (showSpinner) setLoading(true);
    try {
      const result = await apiRequest<RatingResponse>(
        `/api/customer/errands/${encodeURIComponent(errandId)}/rating`,
      );
      setRatingData(result);
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Rating details could not be loaded.");
    } finally {
      requestInFlightRef.current = false;
      setLoading(false);
    }
  }, [errandId]);

  useEffect(() => {
    void loadRating(true);
  }, [loadRating]);

  useEffect(() => {
    if (ratingData?.alreadyRated) {
      navigationRef.current = true;
      goHome();
    }
  }, [ratingData?.alreadyRated]);

  useEffect(() => {
    if (!errandId || ratingData?.canRate || ratingData?.alreadyRated || navigationRef.current) return;
    const timer = setInterval(() => {
      void loadRating(false);
    }, 3000);
    return () => clearInterval(timer);
  }, [errandId, ratingData?.canRate, ratingData?.alreadyRated, loadRating]);

  useFocusEffect(
    useCallback(() => {
      const subscription = BackHandler.addEventListener("hardwareBackPress", () => true);
      return () => subscription.remove();
    }, []),
  );

  const requiresReasonOrComment = score > 0 && score < 3;
  const canSubmit = Boolean(
    ratingData?.canRate &&
    score >= 1 &&
    !submitting &&
    (!requiresReasonOrComment || Boolean(reasonId) || Boolean(comment.trim())),
  );

  const submitRating = useCallback(async () => {
    if (!errandId || !canSubmit) return;
    setSubmitting(true);
    setError("");
    setNotice("");
    try {
      await apiRequest(
        `/api/customer/errands/${encodeURIComponent(errandId)}/rating`,
        {
          method: "POST",
          body: {
            score,
            reasonId: score < 3 ? reasonId : null,
            comment: comment.trim(),
          },
        },
      );
      goHome();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Your rating could not be saved.");
      await loadRating(false);
    } finally {
      setSubmitting(false);
    }
  }, [errandId, canSubmit, score, reasonId, comment, loadRating]);

  return (
    <>
      <Stack.Screen options={{ headerShown: false, gestureEnabled: false }} />
      <SafeAreaView edges={["top", "left", "right", "bottom"]} style={{ flex: 1, backgroundColor: colors.paper }}>
        <View style={{
          minHeight: 62,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: colors.surface,
          borderBottomWidth: 1,
          borderBottomColor: colors.border,
        }}>
          <Text style={{ color: colors.text, fontSize: 18, fontWeight: "900" }}>
            Rate your Runner
          </Text>
        </View>

        {loading && !ratingData ? (
          <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: spacing.md }}>
            <ActivityIndicator size="large" color={colors.blue} />
            <Text style={{ color: colors.textMuted }}>Preparing your rating…</Text>
          </View>
        ) : (
          <>
            <ScrollView
              showsVerticalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={{
                flexGrow: 1,
                padding: spacing.lg,
                justifyContent: "center",
                gap: spacing.xl,
              }}
            >
              <View style={{ alignItems: "center", gap: spacing.sm }}>
                <Text style={{ color: colors.text, fontSize: 23, fontWeight: "900", textAlign: "center" }}>
                  How was your delivery?
                </Text>
                <Text style={{ color: colors.textMuted, fontSize: 13, textAlign: "center", lineHeight: 19 }}>
                  Your feedback helps SaMi keep deliveries reliable.
                </Text>
              </View>

              <View
                accessibilityRole="radiogroup"
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: spacing.sm,
                }}
              >
                {[1, 2, 3, 4, 5].map((value) => (
                  <Pressable
                    key={value}
                    accessibilityRole="radio"
                    accessibilityLabel={`${value} out of 5 stars`}
                    accessibilityState={{ selected: score === value }}
                    disabled={submitting}
                    onPress={() => {
                      setScore(value);
                      setReasonId(null);
                      setError("");
                    }}
                    style={{ padding: spacing.xs }}
                  >
                    <Ionicons
                      name={value <= score ? "star" : "star-outline"}
                      size={42}
                      color={value <= score ? colors.amber : colors.muted}
                    />
                  </Pressable>
                ))}
              </View>

              <Text style={{ color: colors.textMuted, fontSize: 12, textAlign: "center" }}>
                {score ? `${score} out of 5 stars` : "Tap a star to rate"}
              </Text>

              {requiresReasonOrComment ? (
                <View style={{ gap: spacing.md }}>
                  <Text style={{ color: colors.text, fontSize: 14, fontWeight: "900" }}>
                    What went wrong? Choose a reason or leave a comment.
                  </Text>
                  {ratingData?.reasons?.length ? (
                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.sm }}>
                      {ratingData.reasons.map((reason) => {
                        const selected = reasonId === reason.id;
                        return (
                          <Pressable
                            key={reason.id}
                            accessibilityRole="radio"
                            accessibilityState={{ checked: selected }}
                            disabled={submitting}
                            onPress={() => {
                              setReasonId(selected ? null : reason.id);
                              setError("");
                            }}
                            style={{
                              paddingHorizontal: spacing.md,
                              paddingVertical: spacing.sm,
                              borderRadius: 22,
                              borderWidth: 1,
                              borderColor: selected ? colors.blue : colors.border,
                              backgroundColor: selected ? colors.blueSoft : colors.surface,
                            }}
                          >
                            <Text style={{ color: colors.text, fontSize: 12, fontWeight: "700" }}>
                              {reason.label}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>
                  ) : null}
                </View>
              ) : null}

              <View style={{ gap: spacing.sm }}>
                <Text style={{ color: colors.text, fontSize: 13, fontWeight: "800" }}>
                  {requiresReasonOrComment ? "Comment (or choose a reason above)" : "Leave a comment (optional)"}
                </Text>
                <TextInput
                  value={comment}
                  onChangeText={setComment}
                  editable={!submitting}
                  multiline
                  maxLength={1200}
                  placeholder="Write your feedback…"
                  placeholderTextColor={colors.textMuted}
                  textAlignVertical="top"
                  style={{
                    minHeight: 104,
                    padding: spacing.md,
                    borderRadius: 14,
                    borderWidth: 1,
                    borderColor: colors.border,
                    backgroundColor: colors.surface,
                    color: colors.text,
                    fontSize: 14,
                  }}
                />
                <Text style={{ color: colors.textMuted, fontSize: 11, textAlign: "right" }}>
                  {comment.length}/1200
                </Text>
              </View>

              {!ratingData?.canRate ? (
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", gap: spacing.sm }}>
                  <ActivityIndicator size="small" color={colors.blue} />
                  <Text style={{ color: colors.textMuted, fontSize: 12 }}>
                    Waiting for payment confirmation and Runner completion…
                  </Text>
                </View>
              ) : null}

              {error ? <Text style={{ color: colors.red, fontSize: 13 }}>{error}</Text> : null}
              {notice ? <Text style={{ color: colors.success, fontSize: 13 }}>{notice}</Text> : null}
            </ScrollView>

            <View style={{
              paddingHorizontal: spacing.lg,
              paddingTop: spacing.md,
              paddingBottom: Math.max(insets.bottom, spacing.md),
              borderTopWidth: 1,
              borderTopColor: colors.border,
              backgroundColor: colors.surface,
            }}>
              <Pressable
                accessibilityRole="button"
                disabled={!canSubmit}
                onPress={() => void submitRating()}
                style={{
                  minHeight: 52,
                  borderRadius: 15,
                  alignItems: "center",
                  justifyContent: "center",
                  backgroundColor: colors.navy,
                  opacity: canSubmit ? 1 : 0.45,
                }}
              >
                {submitting ? (
                  <ActivityIndicator color="#FFFFFF" />
                ) : (
                  <Text style={{ color: "#FFFFFF", fontSize: 14, fontWeight: "900" }}>
                    CONFIRM
                  </Text>
                )}
              </Pressable>
            </View>
          </>
        )}
      </SafeAreaView>
    </>
  );
}
