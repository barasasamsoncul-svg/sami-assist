import { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Animated,
  Easing,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";

import type { RunnerJob } from "@/api";
import {
  runnerElevation,
  runnerMotion,
  runnerRadii,
  runnerSpacing,
  runnerTouchTargets,
  runnerTypography,
  useRunnerTheme,
} from "@/theme";

import { money } from "../utils";

type IncomingErrandBusy = "accept" | "decline" | null;

type Props = {
  errand: RunnerJob | null;
  bottomInset: number;
  busy: IncomingErrandBusy;
  error: string;
  onAccept: () => void;
  onDecline: () => void;
};

function getServiceLabel(category: string): string {
  return /shop/i.test(category)
    ? "Shop & Deliver"
    : "Pick Up & Deliver";
}

function formatDistance(distanceKm: number | null): string {
  if (
    distanceKm === null ||
    !Number.isFinite(distanceKm) ||
    distanceKm < 0
  ) {
    return "Not available";
  }

  return `${distanceKm.toFixed(1)} km`;
}

function RouteDetail({
  icon,
  label,
  value,
  isLast = false,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  value: string;
  isLast?: boolean;
}) {
  const { colors } = useRunnerTheme();

  return (
    <View style={styles.routeDetail}>
      <View style={styles.routeIconColumn}>
        <View
          style={[
            styles.routeIcon,
            { backgroundColor: colors.blueSoft },
          ]}
        >
          <Ionicons
            name={icon}
            size={17}
            color={colors.blue}
          />
        </View>

        {!isLast ? (
          <View
            style={[
              styles.routeConnector,
              { backgroundColor: colors.border },
            ]}
          />
        ) : null}
      </View>

      <View style={styles.routeCopy}>
        <Text
          style={[
            styles.routeLabel,
            { color: colors.textMuted },
          ]}
        >
          {label}
        </Text>

        <Text
          style={[
            styles.routeValue,
            { color: colors.text },
          ]}
          numberOfLines={2}
        >
          {value.trim() || "Address not provided"}
        </Text>
      </View>
    </View>
  );
}

export function IncomingErrandOverlay({
  errand,
  bottomInset,
  busy,
  error,
  onAccept,
  onDecline,
}: Props) {
  const { colors } = useRunnerTheme();
  const { height: screenHeight } = useWindowDimensions();

  const panelHeight = Math.min(
    Math.max(screenHeight * 0.52, 340),
    470,
  );

  const translateY = useRef(
    new Animated.Value(panelHeight),
  ).current;

  const [mounted, setMounted] = useState(Boolean(errand));
  const [displayErrand, setDisplayErrand] =
    useState<RunnerJob | null>(errand);

  const errandRef = useRef(errand);
  errandRef.current = errand;

  const incomingErrandId = errand?.id ?? null;

  useEffect(() => {
    if (errand) {
      setDisplayErrand(errand);
    }
  }, [errand]);

  useEffect(() => {
    if (incomingErrandId) {
      const activeErrand = errandRef.current;

      if (activeErrand) {
        setDisplayErrand(activeErrand);
      }

      setMounted(true);

      translateY.stopAnimation();
      translateY.setValue(panelHeight);

      const animation = Animated.spring(translateY, {
        toValue: 0,
        damping: runnerMotion.spring.damping,
        stiffness: runnerMotion.spring.stiffness,
        mass: runnerMotion.spring.mass,
        useNativeDriver: true,
      });

      animation.start();

      return () => {
        animation.stop();
      };
    }

    if (mounted) {
      translateY.stopAnimation();

      const animation = Animated.timing(translateY, {
        toValue: panelHeight,
        duration: runnerMotion.normal,
        easing: Easing.in(Easing.cubic),
        useNativeDriver: true,
      });

      animation.start(({ finished }) => {
        if (finished) {
          setMounted(false);
          setDisplayErrand(null);
        }
      });

      return () => {
        animation.stop();
      };
    }
  }, [incomingErrandId, panelHeight]);

  if (!mounted || !displayErrand) {
    return null;
  }

  const accepting = busy === "accept";
  const declining = busy === "decline";
  const actionBusy = busy !== null;

  const serviceLabel = getServiceLabel(
    displayErrand.category,
  );

  return (
    <View
      pointerEvents="box-none"
      style={StyleSheet.absoluteFill}
    >
      <Animated.View
        accessibilityViewIsModal
        style={[
          styles.sheet,
          {
            height: panelHeight,
            paddingBottom: Math.max(bottomInset, runnerSpacing.sm),
            backgroundColor: colors.surface,
            borderColor: colors.border,
            transform: [{ translateY }],
          },
        ]}
      >
        {/* SHEET HANDLE */}

        <View style={styles.handleArea}>
          <View
            style={[
              styles.handle,
              { backgroundColor: colors.borderStrong },
            ]}
          />
        </View>

        {/* HEADER */}

        <View style={styles.header}>
          <View style={styles.headerMain}>
            <View
              style={[
                styles.headerIcon,
                { backgroundColor: colors.blueSoft },
              ]}
            >
              <Ionicons
                name="cube-outline"
                size={23}
                color={colors.blue}
              />
            </View>

            <View style={styles.headerCopy}>
              <Text
                style={[
                  styles.eyebrow,
                  { color: colors.textMuted },
                ]}
              >
                INCOMING ERRAND
              </Text>

              <Text
                style={[
                  styles.title,
                  { color: colors.text },
                ]}
                numberOfLines={1}
              >
                {displayErrand.title || serviceLabel}
              </Text>

              <Text
                style={[
                  styles.publicCode,
                  { color: colors.textSubtle },
                ]}
              >
                {displayErrand.publicCode}
              </Text>
            </View>
          </View>

          <View
            style={[
              styles.newBadge,
              { backgroundColor: colors.successSoft },
            ]}
          >
            <View
              style={[
                styles.newBadgeDot,
                { backgroundColor: colors.success },
              ]}
            />

            <Text
              style={[
                styles.newBadgeText,
                { color: colors.success },
              ]}
            >
              NEW
            </Text>
          </View>
        </View>

        {/* DETAILS */}

        <ScrollView
          style={styles.detailsScroll}
          contentContainerStyle={styles.detailsContent}
          showsVerticalScrollIndicator={false}
        >
          <Text
            style={[
              styles.serviceLabel,
              { color: colors.blue },
            ]}
          >
            {serviceLabel}
          </Text>

          {displayErrand.description.trim() ? (
            <Text
              style={[
                styles.description,
                { color: colors.textMuted },
              ]}
            >
              {displayErrand.description}
            </Text>
          ) : null}

          {/* PICKUP AND DELIVERY */}

          <View
            style={[
              styles.routeCard,
              {
                backgroundColor: colors.paper,
                borderColor: colors.border,
              },
            ]}
          >
            <RouteDetail
              icon="radio-button-on"
              label="PICKUP LOCATION"
              value={displayErrand.pickupLabel}
            />

            <RouteDetail
              icon="location-outline"
              label="DELIVERY LOCATION"
              value={displayErrand.destinationLabel}
              isLast
            />
          </View>

          {/* PAYOUT AND DISTANCE */}

          <View
            style={[
              styles.metricsCard,
              {
                backgroundColor: colors.surfaceRaised,
                borderColor: colors.border,
              },
            ]}
          >
            <View style={styles.metric}>
              <View style={styles.metricHeading}>
                <Ionicons
                  name="wallet-outline"
                  size={16}
                  color={colors.success}
                />

                <Text
                  style={[
                    styles.metricLabel,
                    { color: colors.textMuted },
                  ]}
                >
                  YOUR PAYOUT
                </Text>
              </View>

              <Text
                style={[
                  styles.payout,
                  { color: colors.success },
                ]}
                numberOfLines={1}
              >
                {money(
                  displayErrand.runnerPayoutAmount,
                  displayErrand.currency,
                )}
              </Text>
            </View>

            <View
              style={[
                styles.metricDivider,
                { backgroundColor: colors.border },
              ]}
            />

            <View style={styles.metric}>
              <View style={styles.metricHeading}>
                <Ionicons
                  name="navigate-outline"
                  size={16}
                  color={colors.blue}
                />

                <Text
                  style={[
                    styles.metricLabel,
                    { color: colors.textMuted },
                  ]}
                >
                  ERRAND DISTANCE
                </Text>
              </View>

              <Text
                style={[
                  styles.distance,
                  { color: colors.text },
                ]}
              >
                {formatDistance(displayErrand.distanceKm)}
              </Text>
            </View>
          </View>

          {/* MAP PREVIEW NOTE */}

          <View style={styles.mapPreviewNote}>
            <Ionicons
              name="map-outline"
              size={17}
              color={colors.blue}
            />

            <Text
              style={[
                styles.mapPreviewText,
                { color: colors.textMuted },
              ]}
            >
              Review the pickup route on the map before accepting.
            </Text>
          </View>

          {/* ACTION ERROR */}

          {error ? (
            <View
              accessibilityRole="alert"
              style={[
                styles.errorCard,
                {
                  backgroundColor: colors.dangerSoft,
                  borderColor: colors.red,
                },
              ]}
            >
              <Ionicons
                name="alert-circle-outline"
                size={18}
                color={colors.red}
              />

              <Text
                style={[
                  styles.errorText,
                  { color: colors.red },
                ]}
              >
                {error}
              </Text>
            </View>
          ) : null}
        </ScrollView>

        {/* ACTIONS */}

        <View
          style={[
            styles.actions,
            { borderTopColor: colors.border },
          ]}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Decline incoming errand"
            disabled={actionBusy}
            onPress={onDecline}
            style={({ pressed }) => [
              styles.declineButton,
              {
                backgroundColor: colors.surface,
                borderColor: colors.borderStrong,
                opacity: actionBusy
                  ? 0.5
                  : pressed
                    ? 0.72
                    : 1,
              },
            ]}
          >
            {declining ? (
              <ActivityIndicator
                size="small"
                color={colors.red}
              />
            ) : (
              <Ionicons
                name="close"
                size={19}
                color={colors.red}
              />
            )}

            <Text
              style={[
                styles.declineText,
                { color: colors.red },
              ]}
            >
              {declining ? "Declining..." : "Decline"}
            </Text>
          </Pressable>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Accept incoming errand"
            disabled={actionBusy}
            onPress={onAccept}
            style={({ pressed }) => [
              styles.acceptButton,
              {
                backgroundColor: colors.blueAction,
                opacity: actionBusy
                  ? 0.65
                  : pressed
                    ? 0.82
                    : 1,
              },
            ]}
          >
            {accepting ? (
              <ActivityIndicator
                size="small"
                color={colors.onBlue}
              />
            ) : (
              <Ionicons
                name="checkmark"
                size={20}
                color={colors.onBlue}
              />
            )}

            <Text
              style={[
                styles.acceptText,
                { color: colors.onBlue },
              ]}
            >
              {accepting ? "Accepting..." : "Accept errand"}
            </Text>
          </Pressable>
        </View>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  sheet: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    borderTopLeftRadius: runnerRadii.xxl,
    borderTopRightRadius: runnerRadii.xxl,
    borderTopWidth: 1,
    overflow: "hidden",
    elevation: runnerElevation.modal,
    shadowColor: "#000000",
    shadowOpacity: 0.2,
    shadowRadius: 18,
    shadowOffset: {
      width: 0,
      height: -7,
    },
    zIndex: 50,
  },

  handleArea: {
    alignItems: "center",
    justifyContent: "center",
    paddingTop: runnerSpacing.xs,
    paddingBottom: runnerSpacing.sm,
  },

  handle: {
    width: 42,
    height: 5,
    borderRadius: runnerRadii.pill,
  },

  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: runnerSpacing.lg,
    paddingBottom: runnerSpacing.md,
  },

  headerMain: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    minWidth: 0,
  },

  headerIcon: {
    width: 48,
    height: 48,
    borderRadius: runnerRadii.md,
    alignItems: "center",
    justifyContent: "center",
    marginRight: runnerSpacing.sm,
  },

  headerCopy: {
    flex: 1,
    minWidth: 0,
  },

  eyebrow: {
    fontSize: runnerTypography.eyebrow,
    fontWeight: runnerTypography.fontWeight.bold,
    letterSpacing: 0.8,
    marginBottom: 2,
  },

  title: {
    fontSize: runnerTypography.subtitle,
    lineHeight: 23,
    fontWeight: runnerTypography.fontWeight.bold,
  },

  publicCode: {
    fontSize: runnerTypography.caption,
    marginTop: 2,
  },

  newBadge: {
    flexDirection: "row",
    alignItems: "center",
    borderRadius: runnerRadii.pill,
    paddingHorizontal: runnerSpacing.sm,
    paddingVertical: runnerSpacing.xs,
    marginLeft: runnerSpacing.xs,
  },

  newBadgeDot: {
    width: 7,
    height: 7,
    borderRadius: runnerRadii.pill,
    marginRight: 6,
  },

  newBadgeText: {
    fontSize: runnerTypography.eyebrow,
    fontWeight: runnerTypography.fontWeight.bold,
    letterSpacing: 0.5,
  },

  detailsScroll: {
    flex: 1,
  },

  detailsContent: {
    paddingHorizontal: runnerSpacing.lg,
    paddingBottom: runnerSpacing.md,
  },

  serviceLabel: {
    fontSize: runnerTypography.body,
    fontWeight: runnerTypography.fontWeight.bold,
    marginBottom: runnerSpacing.xs,
  },

  description: {
    fontSize: runnerTypography.bodySmall,
    lineHeight: runnerTypography.bodySmall * runnerTypography.lineHeight.normal,
    marginBottom: runnerSpacing.md,
  },

  routeCard: {
    borderWidth: 1,
    borderRadius: runnerRadii.lg,
    paddingHorizontal: runnerSpacing.md,
    paddingVertical: runnerSpacing.sm,
    marginBottom: runnerSpacing.sm,
  },

  routeDetail: {
    flexDirection: "row",
    minHeight: 58,
  },

  routeIconColumn: {
    width: 30,
    alignItems: "center",
  },

  routeIcon: {
    width: 28,
    height: 28,
    borderRadius: runnerRadii.pill,
    alignItems: "center",
    justifyContent: "center",
  },

  routeConnector: {
    width: 2,
    flex: 1,
    minHeight: 14,
    marginVertical: 3,
  },

  routeCopy: {
    flex: 1,
    paddingLeft: runnerSpacing.sm,
    paddingBottom: runnerSpacing.sm,
  },

  routeLabel: {
    fontSize: runnerTypography.eyebrow,
    fontWeight: runnerTypography.fontWeight.bold,
    letterSpacing: 0.55,
    marginBottom: 3,
  },

  routeValue: {
    fontSize: runnerTypography.bodySmall,
    lineHeight: runnerTypography.bodySmall * runnerTypography.lineHeight.normal,
    fontWeight: runnerTypography.fontWeight.medium,
  },

  metricsCard: {
    flexDirection: "row",
    alignItems: "center",
    borderWidth: 1,
    borderRadius: runnerRadii.lg,
    padding: runnerSpacing.md,
    marginBottom: runnerSpacing.sm,
  },

  metric: {
    flex: 1,
    minWidth: 0,
  },

  metricHeading: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: runnerSpacing.xs,
  },

  metricLabel: {
    fontSize: runnerTypography.eyebrow,
    fontWeight: runnerTypography.fontWeight.bold,
    marginLeft: 6,
    letterSpacing: 0.3,
  },

  payout: {
    fontSize: runnerTypography.title,
    fontWeight: runnerTypography.fontWeight.bold,
  },

  distance: {
    fontSize: runnerTypography.subtitle,
    fontWeight: runnerTypography.fontWeight.bold,
  },

  metricDivider: {
    width: 1,
    alignSelf: "stretch",
    marginHorizontal: runnerSpacing.md,
  },

  mapPreviewNote: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: runnerSpacing.xs,
  },

  mapPreviewText: {
    flex: 1,
    fontSize: runnerTypography.caption,
    lineHeight: runnerTypography.caption * runnerTypography.lineHeight.normal,
    marginLeft: runnerSpacing.xs,
  },

  errorCard: {
    flexDirection: "row",
    alignItems: "flex-start",
    borderWidth: 1,
    borderRadius: runnerRadii.md,
    padding: runnerSpacing.sm,
    marginTop: runnerSpacing.xs,
  },

  errorText: {
    flex: 1,
    fontSize: runnerTypography.caption,
    lineHeight: runnerTypography.caption * runnerTypography.lineHeight.normal,
    marginLeft: runnerSpacing.xs,
  },

  actions: {
    flexDirection: "row",
    alignItems: "center",
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: runnerSpacing.lg,
    paddingTop: runnerSpacing.md,
    gap: runnerSpacing.sm,
  },

  declineButton: {
    flex: 0.85,
    minHeight: runnerTouchTargets.primary,
    borderWidth: 1,
    borderRadius: runnerRadii.md,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: runnerSpacing.sm,
  },

  declineText: {
    fontSize: runnerTypography.bodySmall,
    fontWeight: runnerTypography.fontWeight.bold,
    marginLeft: 5,
  },

  acceptButton: {
    flex: 1.4,
    minHeight: runnerTouchTargets.primary,
    borderRadius: runnerRadii.md,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: runnerSpacing.sm,
  },

  acceptText: {
    fontSize: runnerTypography.bodySmall,
    fontWeight: runnerTypography.fontWeight.bold,
    marginLeft: 6,
  },
});