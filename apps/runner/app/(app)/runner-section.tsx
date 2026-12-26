import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { unregisterRunnerPushToken } from "@/features/notifications/RunnerPushNotificationRegistration";
import { getNativeVoipRegistration } from "@/features/notifications/sami-voip-native";
import {
  runnerRadii,
  runnerSpacing,
  runnerTouchTargets,
  runnerTypography,
  useRunnerTheme,
  type RunnerThemeColors,
  type RunnerThemeMode,
} from "@/theme";

import {
  apiRequest,
  clearRunnerSession,
} from "@/api";

type Section =
  | "offers"
  | "rating"
  | "acceptance"
  | "menu"
  | "help"
  | "performance"
  | "earnings"
  | "settings"
  | "privacy";

const TITLES: Record<Section, string> = {
  offers: "Offers & Rewards",
  rating: "Your rating",
  acceptance: "Acceptance rate",
  performance: "Performance",
  earnings: "Earnings",
  settings: "Settings",
  privacy: "Privacy",
  menu: "Runner menu",
  help: "Help & support",
};

export default function RunnerDashboardSectionScreen() {
  const params = useLocalSearchParams<{ section?: string }>();
  const insets = useSafeAreaInsets();

  const {
    colors,
    mode,
    setMode,
    showOverlay,
  } = useRunnerTheme();

  const rawSection = String(params.section ?? "offers");

  const section: Section = (
    [
      "offers",
      "rating",
      "acceptance",
      "menu",
      "help",
      "performance",
      "earnings",
      "settings",
      "privacy",
    ] as string[]
  ).includes(rawSection)
    ? (rawSection as Section)
    : "offers";

  const [signingOut, setSigningOut] = useState(false);

  const pageTitle = TITLES[section];

  const handleSignOut = useCallback(() => {
    if (signingOut) {
      return;
    }

    showOverlay({
      type: "confirmation",
      title: "Sign out?",
      message: "Are you sure you want to sign out of SaMi Runner?",
      primaryAction: {
        label: "Sign out",
        tone: "danger",
        onClick: () => {
          setSigningOut(true);

void (async () => {
  await unregisterRunnerPushToken().catch((cause) => {
    // The authenticated logout endpoint retries device deactivation
    // using the token persisted in SecureStore.
    console.warn(
      "[SaMi Runner Auth] Device push-token cleanup will be retried during sign-out.",
      cause instanceof Error ? cause.message : "Unknown error",
    );
  });

  const voipRegistration = getNativeVoipRegistration();
  if (voipRegistration.token) {
    await apiRequest("/api/notifications/voip-devices", {
      method: "POST",
      body: {
        action: "unregister",
        token: voipRegistration.token,
        environment: voipRegistration.environment,
      },
    }).catch(() => undefined);
  }

  await clearRunnerSession({
    voipPushToken: voipRegistration.token,
    voipEnvironment: voipRegistration.environment,
  });
})().finally(() => {
              setSigningOut(false);
              router.dismissAll();
              router.replace({
                pathname: "/",
                params: { signedOut: "1" },
              });
            });
        },
      },
      secondaryAction: {
        label: "Cancel",
      },
    });
  }, [showOverlay, signingOut]);

  const emptyCopy = useMemo(() => {
    if (section === "rating") {
      return "Customer rating data is not currently exposed by the Runner API. This page is ready for the rating history when that service is connected.";
    }

    if (section === "acceptance") {
      return "Offer acceptance statistics are not currently exposed by the Runner API. This page is ready for the live acceptance rate and its history when that service is connected.";
    }

    if (section === "help") {
      return "Support details have not yet been connected to the Runner app. This space is reserved for SaMi support channels and help topics.";
    }

    return "Choose an option below.";
  }, [section]);

  return (
    <View style={[styles.root, { backgroundColor: colors.paper }]}>
      <View
        style={[
          styles.header,
          {
            paddingTop: insets.top + runnerSpacing.xs,
            backgroundColor: colors.surface,
            borderBottomColor: colors.divider,
          },
        ]}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Go back to dashboard"
          onPress={() => router.back()}
          style={[
            styles.headerButton,
            {
              backgroundColor: colors.surfaceRaised,
              borderColor: colors.border,
            },
          ]}
        >
          <Ionicons name="arrow-back" size={21} color={colors.icon} />
        </Pressable>

        <Text style={[styles.headerTitle, { color: colors.text }]}>
          {pageTitle}
        </Text>

        <View style={styles.headerSpacer} />
      </View>

      <ScrollView
        contentContainerStyle={[
          styles.content,
          { paddingBottom: insets.bottom + runnerSpacing.xl },
        ]}
        showsVerticalScrollIndicator={false}
      >
        {section === "offers" ? (
          <>
            <View
              style={[
                styles.introCard,
                {
                  backgroundColor: colors.surface,
                  borderColor: colors.border,
                },
              ]}
            >
              <View
                style={[
                  styles.introIcon,
                  { backgroundColor: colors.blueSoft },
                ]}
              >
                <Ionicons
                  name="gift-outline"
                  size={25}
                  color={colors.blue}
                />
              </View>

              <View style={styles.flexOne}>
                <Text
                  style={[
                    styles.introTitle,
                    { color: colors.text },
                  ]}
                >
                  Offers & Rewards
                </Text>

                <Text
                  style={[
                    styles.introCopy,
                    { color: colors.textMuted },
                  ]}
                >
                  Discover SaMi promotions, incentives and
                  rewards designed for Runner partners.
                </Text>
              </View>
            </View>

            <View
              style={[
                styles.emptyCard,
                {
                  backgroundColor: colors.surface,
                  borderColor: colors.border,
                },
              ]}
            >
              <Ionicons
                name="gift-outline"
                size={34}
                color={colors.iconMuted}
              />

              <Text
                style={[
                  styles.cardTitle,
                  { color: colors.text },
                ]}
              >
                Nothing available yet
              </Text>

              <Text
                style={[
                  styles.bodyText,
                  {
                    color: colors.textMuted,
                    textAlign: "center",
                  },
                ]}
              >
                Promotions and rewards will appear here when
                they become available. Customer errands arrive
                separately through Incoming Errand.
              </Text>
            </View>
          </>
        ) : section === "performance" ? (
          <PerformanceOverview colors={colors} />
        ) : section === "earnings" ? (
          <EarningsOverview colors={colors} />
        ) : section === "settings" ? (
          <SettingsOverview
            colors={colors}
            mode={mode}
            setMode={setMode}
          />
        ) : section === "privacy" ? (
          <PrivacyOverview colors={colors} />
        ) : section === "menu" ? (
          <>
            <View
              style={[
                styles.introCard,
                {
                  backgroundColor: colors.surface,
                  borderColor: colors.border,
                },
              ]}
            >
              <View
                style={[
                  styles.introIcon,
                  { backgroundColor: colors.blueSoft },
                ]}
              >
                <Ionicons
                  name="grid-outline"
                  size={24}
                  color={colors.blue}
                />
              </View>

              <View style={styles.flexOne}>
                <Text style={[styles.introTitle, { color: colors.text }]}>
                  Your Runner account
                </Text>

                <Text
                  style={[
                    styles.introCopy,
                    { color: colors.textMuted },
                  ]}
                >
                  Account and app actions.
                </Text>
              </View>
            </View>

            <MenuRow
              colors={colors}
              icon="person-circle-outline"
              label="Runner profile"
              onPress={() => router.push("/(app)/profile-setup" as never)}
            />

            <MenuRow
              colors={colors}
              icon="headset-outline"
              label="Help & support"
              onPress={() =>
                router.push({
                  pathname: "/(app)/runner-section" as never,
                  params: { section: "help" },
                } as never)
              }
            />

            <MenuRow
              colors={colors}
              icon="settings-outline"
              label="Settings"
              onPress={() =>
                router.push({
                  pathname: "/(app)/runner-section" as never,
                  params: { section: "settings" },
                } as never)
              }
            />

            <MenuRow
              colors={colors}
              icon="shield-checkmark-outline"
              label="Privacy"
              onPress={() =>
                router.push({
                  pathname: "/(app)/runner-section" as never,
                  params: { section: "privacy" },
                } as never)
              }
            />

            <MenuRow
              colors={colors}
              icon="log-out-outline"
              label={signingOut ? "Signing out…" : "Sign out"}
              danger
              disabled={signingOut}
              onPress={handleSignOut}
            />
          </>
        ) : (
          <View
            style={[
              styles.emptyCard,
              {
                backgroundColor: colors.surface,
                borderColor: colors.border,
              },
            ]}
          >
            <Ionicons
              name={
                section === "rating"
                  ? "star-outline"
                  : section === "acceptance"
                    ? "trending-up-outline"
                    : "headset-outline"
              }
              size={32}
              color={colors.blue}
            />

            <Text style={[styles.cardTitle, { color: colors.text }]}>
              {pageTitle}
            </Text>

            <Text
              style={[
                styles.bodyText,
                { color: colors.textMuted, textAlign: "center" },
              ]}
            >
              {emptyCopy}
            </Text>
          </View>
        )}
      </ScrollView>
    </View>
  );
}

function MenuRow({
  colors,
  icon,
  label,
  onPress,
  danger = false,
  disabled = false,
}: {
  colors: RunnerThemeColors;
  icon: React.ComponentProps<typeof Ionicons>["name"];
  label: string;
  onPress: () => void;
  danger?: boolean;
  disabled?: boolean;
}) {
  const iconColor = danger ? colors.red : colors.blue;
  const textColor = danger ? colors.red : colors.text;

  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.menuRow,
        {
          borderBottomColor: colors.divider,
          opacity: disabled ? 0.55 : pressed ? 0.7 : 1,
        },
      ]}
    >
      <Ionicons name={icon} size={23} color={iconColor} />

      <Text style={[styles.menuRowText, { color: textColor }]}>
        {label}
      </Text>

      <Ionicons
        name="chevron-forward"
        size={19}
        color={danger ? colors.red : colors.iconMuted}
      />
    </Pressable>
  );
}

function PerformanceOverview({
  colors,
}: {
  colors: RunnerThemeColors;
}) {
  const metrics = [
    {
      icon: "star-outline" as const,
      label: "Customer rating",
      value: "— / 5",
      color: colors.amber,
    },
    {
      icon: "trending-up-outline" as const,
      label: "Acceptance rate",
      value: "—%",
      color: colors.blue,
    },
    {
      icon: "close-circle-outline" as const,
      label: "Cancellation rate",
      value: "—%",
      color: colors.red,
    },
  ];

  return (
    <View style={styles.overviewStack}>
      <View
        style={[
          styles.overviewCard,
          {
            backgroundColor: colors.surface,
            borderColor: colors.border,
          },
        ]}
      >
        <View style={styles.overviewHeadingRow}>
          <View
            style={[
              styles.overviewIcon,
              { backgroundColor: colors.warningSoft },
            ]}
          >
            <Ionicons
              name="trophy-outline"
              size={24}
              color={colors.warning}
            />
          </View>

          <View style={styles.flexOne}>
            <Text
              style={[
                styles.eyebrow,
                { color: colors.textMuted },
              ]}
            >
              SAMI PERFORMANCE TIERS
            </Text>

            <Text style={[styles.overviewTitle, { color: colors.text }]}>
              Silver tier
            </Text>
          </View>
        </View>

        <View style={styles.pointsRow}>
          <Text style={[styles.secondaryText, { color: colors.textMuted }]}>
            Points progress
          </Text>

          <Text style={[styles.pointsValue, { color: colors.text }]}>
            200 / 1,000 PTS
          </Text>
        </View>

        <View
          style={[
            styles.progressTrack,
            { backgroundColor: colors.surfaceSunken },
          ]}
        >
          <View
            style={[
              styles.progressFill,
              { backgroundColor: colors.amber },
            ]}
          />
        </View>

        <View style={styles.pointsRow}>
          <Text style={[styles.secondaryText, { color: colors.textMuted }]}>
            800 points to Gold
          </Text>

          <Text style={[styles.secondaryText, { color: colors.textMuted }]}>
            20% complete
          </Text>
        </View>

        <View
          style={[
            styles.tierLabels,
            { borderTopColor: colors.divider },
          ]}
        >
          {(["Silver", "Gold", "Platinum", "Diamond"] as const).map(
            (tier) => (
              <Text
                key={tier}
                style={[
                  styles.tierLabel,
                  { color: colors.textMuted },
                ]}
              >
                {tier}
              </Text>
            ),
          )}
        </View>

        <Text style={[styles.secondaryText, { color: colors.textMuted }]}>
          This tier layout is ready for live points and progression from the
          SaMi performance service.
        </Text>
      </View>

      <View style={styles.subsection}>
        <Text style={[styles.subsectionTitle, { color: colors.text }]}>
          Performance overview
        </Text>

        <View
          style={[
            styles.metricList,
            {
              backgroundColor: colors.surface,
              borderColor: colors.border,
            },
          ]}
        >
          {metrics.map((metric, index) => (
            <View key={metric.label}>
              {index > 0 ? (
                <View
                  style={[
                    styles.separator,
                    { backgroundColor: colors.divider },
                  ]}
                />
              ) : null}

              <View style={styles.metricRow}>
                <Ionicons
                  name={metric.icon}
                  size={22}
                  color={metric.color}
                />

                <Text
                  style={[
                    styles.metricLabel,
                    { color: colors.textMuted },
                  ]}
                >
                  {metric.label}
                </Text>

                <Text
                  style={[
                    styles.metricValue,
                    { color: colors.text },
                  ]}
                >
                  {metric.value}
                </Text>
              </View>
            </View>
          ))}
        </View>
      </View>

      <InformationRow
        colors={colors}
        icon="information-circle-outline"
        message="Live customer ratings, acceptance rate, cancellations and tier points are not currently returned by the Runner API. These values are intentionally shown as unavailable rather than estimated."
      />
    </View>
  );
}

function EarningsOverview({
  colors,
}: {
  colors: RunnerThemeColors;
}) {
  type WalletTransaction = {
    id: string;
    amount: string;
    currency: string;
    description: string;
    created_at: string;
    public_code: string;
    title: string;
  };
  const [wallet, setWallet] = useState<{
    balance: string;
    totalEarned: string;
    transactionCount: number;
    currency: string;
    transactions: WalletTransaction[];
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    apiRequest<{ wallet: NonNullable<typeof wallet> }>("/api/runner/wallet")
      .then((result) => {
        if (active) setWallet(result.wallet);
      })
      .catch((cause) => {
        if (active) setError(cause instanceof Error ? cause.message : "Wallet details could not be loaded.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, []);

  const money = (value: string | number) => {
    const amount = Number(value || 0);
    return `KSh ${(Number.isFinite(amount) ? amount : 0).toLocaleString("en-KE", { maximumFractionDigits: 2 })}`;
  };

  return (
    <View style={styles.overviewStack}>
      <View style={[styles.overviewCard, { backgroundColor: colors.surface, borderColor: colors.border }]}>
        <View style={[styles.overviewIcon, { backgroundColor: colors.blueSoft }]}>
          <Ionicons name="wallet-outline" size={24} color={colors.blue} />
        </View>
        <Text style={[styles.eyebrow, { color: colors.textMuted }]}>RUNNER WALLET</Text>
        <Text style={[styles.earningsValue, { color: colors.text }]}>
          {loading ? "Loading…" : money(wallet?.balance ?? 0)}
        </Text>
        <Text style={[styles.bodyText, { color: colors.textMuted }]}>
          {wallet ? `${money(wallet.totalEarned)} earned from ${wallet.transactionCount} completed in-app errand(s).` : "Verified net earnings appear here after completed M-PESA errands."}
        </Text>
        {error ? <Text style={[styles.bodyText, { color: colors.textMuted }]}>{error}</Text> : null}
      </View>

      <View style={[styles.overviewCard, { backgroundColor: colors.surface, borderColor: colors.border }]}>
        <Text style={[styles.cardTitle, { color: colors.text }]}>Wallet history</Text>
        {loading && !wallet ? <Text style={[styles.bodyText, { color: colors.textMuted }]}>Loading transactions…</Text> : null}
        {!loading && !wallet?.transactions.length ? <Text style={[styles.bodyText, { color: colors.textMuted }]}>No completed in-app errand earnings yet.</Text> : null}
        {wallet?.transactions.map((transaction) => (
          <View key={transaction.id} style={{ paddingVertical: runnerSpacing.md, borderTopWidth: 1, borderTopColor: colors.border, gap: 4 }}>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: runnerSpacing.sm }}>
              <Text style={[styles.bodyText, { color: colors.text, flex: 1, fontWeight: "800" }]}>{transaction.title || transaction.public_code}</Text>
              <Text style={[styles.bodyText, { color: colors.text, fontWeight: "900" }]}>{money(transaction.amount)}</Text>
            </View>
            <Text style={[styles.bodyText, { color: colors.textMuted }]}>{transaction.public_code} · {new Date(transaction.created_at).toLocaleString()}</Text>
            <Text style={[styles.bodyText, { color: colors.textMuted }]}>{transaction.description}</Text>
          </View>
        ))}
      </View>

      <InformationRow
        colors={colors}
        icon="information-circle-outline"
        message="Wallet credits are the stored net Runner earnings after SaMi commission. They post once, after an errand is completed and its upfront M-PESA payment is verified. Cash is collected directly from the Customer."
      />
    </View>
  );
}

function SettingsOverview({
  colors,
  mode,
  setMode,
}: {
  colors: RunnerThemeColors;
  mode: RunnerThemeMode;
  setMode: (mode: RunnerThemeMode) => Promise<void>;
}) {
  return (
    <View style={styles.overviewStack}>
      <View
        style={[
          styles.overviewCard,
          {
            backgroundColor: colors.surface,
            borderColor: colors.border,
          },
        ]}
      >
        <Text style={[styles.subsectionTitle, { color: colors.text }]}>
          Appearance
        </Text>

        <Text style={[styles.bodyText, { color: colors.textMuted }]}>
          Choose how SaMi Runner looks. Your preference is saved on this
          device.
        </Text>

        <View style={styles.appearanceOptions}>
          {(["light", "dark"] as const).map((choice) => {
            const selected = mode === choice;

            return (
              <Pressable
                key={choice}
                accessibilityRole="button"
                accessibilityState={{ selected }}
                onPress={() => void setMode(choice)}
                style={({ pressed }) => [
                  styles.appearanceOption,
                  {
                    backgroundColor: selected
                      ? colors.blueSoft
                      : colors.surfaceRaised,
                    borderColor: selected
                      ? colors.blue
                      : colors.border,
                    opacity: pressed ? 0.75 : 1,
                  },
                ]}
              >
                <Ionicons
                  name={
                    choice === "light"
                      ? "sunny-outline"
                      : "moon-outline"
                  }
                  size={19}
                  color={selected ? colors.blue : colors.iconMuted}
                />

                <Text
                  style={[
                    styles.appearanceLabel,
                    {
                      color: selected ? colors.blue : colors.text,
                    },
                  ]}
                >
                  {choice === "light" ? "Light" : "Dark"}
                </Text>

                {selected ? (
                  <Ionicons
                    name="checkmark-circle"
                    size={18}
                    color={colors.blue}
                  />
                ) : null}
              </Pressable>
            );
          })}
        </View>
      </View>

      <Pressable
        onPress={() => router.push("/(app)/profile-setup" as never)}
        accessibilityRole="button"
        style={({ pressed }) => [
          styles.profileLink,
          {
            backgroundColor: colors.surface,
            borderColor: colors.border,
            opacity: pressed ? 0.75 : 1,
          },
        ]}
      >
        <Ionicons
          name="person-circle-outline"
          size={23}
          color={colors.blue}
        />

        <View style={styles.flexOne}>
          <Text style={[styles.profileLinkTitle, { color: colors.text }]}>
            Runner profile
          </Text>

          <Text
            style={[
              styles.secondaryText,
              { color: colors.textMuted },
            ]}
          >
            Personal details and documents
          </Text>
        </View>

        <Ionicons
          name="chevron-forward"
          size={19}
          color={colors.iconMuted}
        />
      </Pressable>
    </View>
  );
}

function PrivacyOverview({
  colors,
}: {
  colors: RunnerThemeColors;
}) {
  return (
    <View style={styles.overviewStack}>
      <View
        style={[
          styles.overviewCard,
          {
            backgroundColor: colors.surface,
            borderColor: colors.border,
          },
        ]}
      >
        <View
          style={[
            styles.overviewIcon,
            { backgroundColor: colors.blueSoft },
          ]}
        >
          <Ionicons
            name="location-outline"
            size={24}
            color={colors.blue}
          />
        </View>

        <Text style={[styles.overviewTitle, { color: colors.text }]}>
          Location sharing
        </Text>

        <Text style={[styles.bodyText, { color: colors.textMuted }]}>
          SaMi Runner uses your location while you are online or completing
          an accepted errand. This supports dispatch and live errand progress
          for customers.
        </Text>

        <View
          style={[
            styles.separator,
            { backgroundColor: colors.divider },
          ]}
        />

        <View style={styles.privacyStatus}>
          <Ionicons
            name="checkmark-circle-outline"
            size={19}
            color={colors.success}
          />

          <Text
            style={[
              styles.privacyStatusText,
              { color: colors.success },
            ]}
          >
            Tracking stops when you go offline or finish your errand.
          </Text>
        </View>
      </View>

      <InformationRow
        colors={colors}
        icon="shield-checkmark-outline"
        message="You can review and change location permissions in your Android app settings. SaMi Runner's availability controls determine when work-related location tracking is active."
        positive
      />
    </View>
  );
}

function InformationRow({
  colors,
  icon,
  message,
  positive = false,
}: {
  colors: RunnerThemeColors;
  icon: React.ComponentProps<typeof Ionicons>["name"];
  message: string;
  positive?: boolean;
}) {
  return (
    <View
      style={[
        styles.informationRow,
        {
          borderBottomColor: colors.divider,
        },
      ]}
    >
      <Ionicons
        name={icon}
        size={21}
        color={positive ? colors.success : colors.blue}
      />

      <Text style={[styles.secondaryText, { color: colors.textMuted }]}>
        {message}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },

  header: {
    minHeight: 60,
    paddingHorizontal: runnerSpacing.md,
    paddingBottom: runnerSpacing.sm,
    flexDirection: "row",
    alignItems: "center",
    gap: runnerSpacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },

  headerButton: {
    width: runnerTouchTargets.minimum,
    height: runnerTouchTargets.minimum,
    borderRadius: runnerRadii.md,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },

  headerTitle: {
    flex: 1,
    fontSize: runnerTypography.subtitle,
    fontWeight: "800",
  },

  headerSpacer: {
    width: runnerTouchTargets.minimum,
  },

  content: {
    paddingHorizontal: runnerSpacing.md,
    paddingTop: runnerSpacing.lg,
    gap: runnerSpacing.lg,
  },

  introCard: {
    borderWidth: 1,
    borderRadius: runnerRadii.lg,
    padding: runnerSpacing.md,
    flexDirection: "row",
    alignItems: "center",
    gap: runnerSpacing.md,
  },

  introIcon: {
    width: 50,
    height: 50,
    borderRadius: runnerRadii.md,
    alignItems: "center",
    justifyContent: "center",
  },

  flexOne: {
    flex: 1,
  },

  introTitle: {
    fontSize: runnerTypography.body,
    fontWeight: "800",
  },

  introCopy: {
    fontSize: runnerTypography.bodySmall,
    lineHeight: 22,
    marginTop: runnerSpacing.xxs,
  },

  emptyCard: {
    minHeight: 210,
    borderWidth: 1,
    borderRadius: runnerRadii.lg,
    alignItems: "center",
    justifyContent: "center",
    padding: runnerSpacing.xl,
    gap: runnerSpacing.md,
  },

  cardTitle: {
    fontSize: runnerTypography.subtitle,
    fontWeight: "800",
    textAlign: "center",
  },

  bodyText: {
    fontSize: runnerTypography.bodySmall,
    lineHeight: 23,
  },

  menuRow: {
    minHeight: runnerTouchTargets.comfortable,
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingVertical: runnerSpacing.md,
    paddingHorizontal: runnerSpacing.xs,
    flexDirection: "row",
    alignItems: "center",
    gap: runnerSpacing.md,
  },

  menuRowText: {
    flex: 1,
    fontSize: runnerTypography.body,
    fontWeight: "700",
  },

  overviewStack: {
    gap: runnerSpacing.lg,
  },

  overviewCard: {
    borderWidth: 1,
    borderRadius: runnerRadii.lg,
    padding: runnerSpacing.lg,
    gap: runnerSpacing.md,
  },

  overviewHeadingRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: runnerSpacing.md,
  },

  overviewIcon: {
    width: 50,
    height: 50,
    borderRadius: runnerRadii.md,
    alignItems: "center",
    justifyContent: "center",
  },

  eyebrow: {
    fontSize: runnerTypography.caption,
    fontWeight: "800",
    letterSpacing: 0.7,
  },

  overviewTitle: {
    fontSize: runnerTypography.title,
    fontWeight: "800",
  },

  pointsRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    flexWrap: "wrap",
    gap: runnerSpacing.sm,
  },

  secondaryText: {
    flex: 1,
    fontSize: runnerTypography.bodySmall,
    lineHeight: 22,
  },

  pointsValue: {
    fontSize: runnerTypography.body,
    fontWeight: "800",
  },

  progressTrack: {
    height: 10,
    borderRadius: runnerRadii.pill,
    overflow: "hidden",
  },

  progressFill: {
    width: "20%",
    height: "100%",
    borderRadius: runnerRadii.pill,
  },

  tierLabels: {
    flexDirection: "row",
    justifyContent: "space-between",
    gap: runnerSpacing.xs,
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: runnerSpacing.md,
  },

  tierLabel: {
    fontSize: runnerTypography.caption,
    fontWeight: "700",
  },

  subsection: {
    gap: runnerSpacing.sm,
  },

  subsectionTitle: {
    fontSize: runnerTypography.subtitle,
    fontWeight: "800",
  },

  metricList: {
    borderWidth: 1,
    borderRadius: runnerRadii.lg,
    paddingHorizontal: runnerSpacing.md,
  },

  metricRow: {
    minHeight: runnerTouchTargets.comfortable,
    flexDirection: "row",
    alignItems: "center",
    gap: runnerSpacing.md,
    paddingVertical: runnerSpacing.sm,
  },

  metricLabel: {
    flex: 1,
    fontSize: runnerTypography.body,
    fontWeight: "600",
  },

  metricValue: {
    fontSize: runnerTypography.body,
    fontWeight: "800",
  },

  separator: {
    height: StyleSheet.hairlineWidth,
  },

  informationRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: runnerSpacing.sm,
    paddingVertical: runnerSpacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },

  earningsValue: {
    fontSize: runnerTypography.display,
    fontWeight: "800",
  },

  appearanceOptions: {
    flexDirection: "row",
    gap: runnerSpacing.md,
    marginTop: runnerSpacing.xs,
  },

  appearanceOption: {
    flex: 1,
    minHeight: runnerTouchTargets.comfortable,
    borderRadius: runnerRadii.md,
    borderWidth: 1,
    paddingHorizontal: runnerSpacing.md,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: runnerSpacing.xs,
  },

  appearanceLabel: {
    fontSize: runnerTypography.body,
    fontWeight: "700",
    textTransform: "capitalize",
  },

  profileLink: {
    minHeight: runnerTouchTargets.comfortable,
    borderWidth: 1,
    borderRadius: runnerRadii.md,
    padding: runnerSpacing.md,
    flexDirection: "row",
    alignItems: "center",
    gap: runnerSpacing.md,
  },

  profileLinkTitle: {
    fontSize: runnerTypography.body,
    fontWeight: "800",
    marginBottom: runnerSpacing.xxs,
  },

  privacyStatus: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: runnerSpacing.sm,
  },

  privacyStatusText: {
    flex: 1,
    fontSize: runnerTypography.bodySmall,
    lineHeight: 22,
    fontWeight: "700",
  },
});