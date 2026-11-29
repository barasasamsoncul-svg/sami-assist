import { useCallback, useState } from "react";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { router, useFocusEffect } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import {
  runnerRadii,
  runnerSpacing,
  runnerTouchTargets,
  runnerTypography,
  useRunnerTheme,
} from "@/theme";

import {
  getRunnerVehicles,
  reactivateRunnerVehicle,
} from "@/vehicle-api";

type VehicleManagementData =
  Awaited<ReturnType<typeof getRunnerVehicles>>;

function getErrorMessage(
  cause: unknown,
  fallback: string,
): string {
  return cause instanceof Error && cause.message.trim()
    ? cause.message
    : fallback;
}

function getVehicleName(vehicle: {
  vehicleLabel?: string;
  vehicleType: string;
}): string {
  if (vehicle.vehicleLabel?.trim()) {
    return vehicle.vehicleLabel;
  }

  switch (vehicle.vehicleType) {
    case "bike":
    case "bicycle":
      return "Bike";

    case "motorbike":
    case "motorcycle":
      return "Motorbike";

    case "vehicle":
    case "car":
      return "Vehicle";

    default:
      return vehicle.vehicleType;
  }
}

function getVehicleIcon(
  vehicleType: string,
): keyof typeof Ionicons.glyphMap {
  if (
    vehicleType === "vehicle" ||
    vehicleType === "car" ||
    vehicleType === "van"
  ) {
    return "car-outline";
  }

  return "bicycle-outline";
}

function getStatusLabel(status: string): string {
  switch (status) {
    case "approved":
      return "APPROVED";

    case "pending_review":
      return "UNDER REVIEW";

    case "changes_required":
      return "CHANGES REQUIRED";

    case "rejected":
      return "REJECTED";

    case "inactive":
      return "SAVED";

    case "cancelled":
      return "CANCELLED";

    default:
      return status.replace(/_/g, " ").toUpperCase();
  }
}

function getFormattedDate(value: string | null): string | null {
  if (!value) {
    return null;
  }

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return value.slice(0, 10);
  }

  return new Intl.DateTimeFormat("en-KE", {
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(date);
}

function getStatusColor(
  status: string,
  colors: ReturnType<typeof useRunnerTheme>["colors"],
) {
  switch (status) {
    case "approved":
    case "active":
      return colors.success;

    case "rejected":
      return colors.red;

    case "changes_required":
      return colors.warning;

    case "pending_review":
      return colors.blue;

    default:
      return colors.textMuted;
  }
}

function getDocumentSummary(
  documents: Array<{
    reviewStatus: string;
  }>,
): string {
  if (documents.length === 0) {
    return "No documents recorded";
  }

  const approved = documents.filter(
    (item) => item.reviewStatus === "approved",
  ).length;

  const rejected = documents.filter(
    (item) => item.reviewStatus === "rejected",
  ).length;

  const pending = documents.filter(
    (item) => item.reviewStatus === "pending",
  ).length;

  return [
    `${documents.length} document${documents.length === 1 ? "" : "s"}`,
    approved ? `${approved} approved` : null,
    pending ? `${pending} pending` : null,
    rejected ? `${rejected} rejected` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/* -------------------------------------------------------------------------- */
/* SCREEN                                                                     */
/* -------------------------------------------------------------------------- */

export default function RunnerVehiclesScreen() {
  const insets = useSafeAreaInsets();
  const { colors, showOverlay } = useRunnerTheme();

  const [data, setData] =
    useState<VehicleManagementData | null>(null);

  const [loading, setLoading] = useState(true);

  const [reloadKey, setReloadKey] = useState(0);

  const [reactivatingVehicleId, setReactivatingVehicleId] =
    useState<string | null>(null);

  /* ------------------------------------------------------------------------ */
  /* LOAD VEHICLE INFORMATION                                                 */
  /* ------------------------------------------------------------------------ */

  useFocusEffect(
    useCallback(() => {
      let isActive = true;

      setLoading(true);

      getRunnerVehicles()
        .then((result) => {
          if (isActive) {
            setData(result);
          }
        })
        .catch((cause: unknown) => {
          if (!isActive) {
            return;
          }

          setData(null);

          showOverlay({
            type: "error",
            title: "Vehicles unavailable",
            message: getErrorMessage(
              cause,
              "Your vehicle information could not be loaded.",
            ),
            primaryAction: {
              label: "Try again",
              onClick: () => {
                setReloadKey((current) => current + 1);
              },
            },
          });
        })
        .finally(() => {
          if (isActive) {
            setLoading(false);
          }
        });

      return () => {
        isActive = false;
      };
    }, [reloadKey, showOverlay]),
  );

  /* ------------------------------------------------------------------------ */
  /* SCREEN DATA                                                              */
  /* ------------------------------------------------------------------------ */

  const activeVehicle = data?.activeVehicle ?? null;

  const pendingReplacement =
    data?.pendingReplacement ?? null;

  const savedVehicles =
  data?.savedVehicles.filter(
    (vehicle) =>
      !vehicle.isActive &&
      vehicle.status === "inactive",
  ) ?? [];

  const previousReplacementRequests =
    data?.replacementRequests.filter(
      (request) => request.id !== pendingReplacement?.id,
    ) ?? [];

  /* ------------------------------------------------------------------------ */
  /* NAVIGATION                                                               */
  /* ------------------------------------------------------------------------ */

  const handleGoBack = useCallback(() => {
    if (router.canGoBack()) {
      router.back();
      return;
    }

    router.replace("/(app)" as never);
  }, []);

  const handleAddVehicle = useCallback(() => {
    if (!data) {
      return;
    }

    if (!data.replacementEligibility.canSubmit) {
      showOverlay({
        type: "warning",
        title: "You can't add a vehicle yet",
        message:
          data.replacementEligibility.blockReason?.trim() ||
          "A vehicle replacement cannot be submitted right now. Please check again later.",
      });

      return;
    }

    router.push(
      "/(app)/settings/add-vehicle" as never,
    );
  }, [data, showOverlay]);

  const handleFixDocuments = useCallback(() => {
    if (
      !pendingReplacement ||
      pendingReplacement.status !== "changes_required"
    ) {
      return;
    }

    router.push({
      pathname: "/(app)/settings/vehicle-documents",
      params: {
        requestId: pendingReplacement.id,
      },
    } as never);
  }, [pendingReplacement]);

  /* ------------------------------------------------------------------------ */
  /* REACTIVATE SAVED VEHICLE                                                 */
  /* ------------------------------------------------------------------------ */

  const handleReactivateVehicle = useCallback(
    async (vehicleId: string) => {
      if (reactivatingVehicleId) {
        return;
      }

      const selectedVehicle = data?.savedVehicles.find(
        (vehicle) => vehicle.id === vehicleId,
      );

      if (!selectedVehicle) {
        return;
      }

      if (!selectedVehicle.canReactivate) {
        showOverlay({
          type: "warning",
          title: "Vehicle cannot be reactivated",
          message:
            selectedVehicle.reactivationBlockReason ||
            "This vehicle is not currently eligible for reactivation.",
        });

        return;
      }

      setReactivatingVehicleId(vehicleId);

      try {
        await reactivateRunnerVehicle(vehicleId);

        // Refresh the displayed active vehicle from the server.
        setReloadKey((current) => current + 1);

        showOverlay({
          type: "success",
          title: "Vehicle reactivated",
          message:
            "Your saved vehicle has been made active. Your Runner availability has not been changed.",
          primaryAction: {
            label: "Done",
          },
        });
      } catch (cause) {
        showOverlay({
          type: "error",
          title: "Vehicle reactivation failed",
          message: getErrorMessage(
            cause,
            "The saved vehicle could not be reactivated. Refresh and try again.",
          ),
          primaryAction: {
            label: "Close",
          },
        });
      } finally {
        setReactivatingVehicleId(null);
      }
    },
    [
      data,
      reactivatingVehicleId,
      showOverlay,
    ],
  );

  /* ------------------------------------------------------------------------ */
  /* DISPLAY VALUES                                                           */
  /* ------------------------------------------------------------------------ */

  const vehicleTitle = activeVehicle
    ? getVehicleName(activeVehicle)
    : "No active vehicle";

  return (
    <View
      style={[
        styles.root,
        { backgroundColor: colors.paper },
      ]}
    >
      <KeyboardAvoidingView
        style={styles.keyboardContainer}
        behavior={
          Platform.OS === "ios" ? "padding" : "height"
        }
        keyboardVerticalOffset={0}
      >
        <ScrollView
          style={styles.scroll}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          contentContainerStyle={[
            styles.content,
            {
              paddingTop:
                insets.top + runnerSpacing.md,
              paddingBottom: runnerSpacing.xl,
            },
          ]}
        >
          {/* HEADER */}

          <View style={styles.header}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Go back"
              onPress={handleGoBack}
              style={({ pressed }) => [
                styles.backButton,
                {
                  opacity: pressed ? 0.76 : 1,
                },
              ]}
            >
              <Ionicons
                name="arrow-back"
                size={21}
                color="#FFFFFF"
              />
            </Pressable>

            <View style={styles.headerText}>
              <Text
                style={[
                  styles.title,
                  { color: colors.text },
                ]}
              >
                Vehicles
              </Text>

              <Text
                style={[
                  styles.subtitle,
                  { color: colors.textMuted },
                ]}
              >
                Manage your active vehicle and saved vehicles.
              </Text>
            </View>
          </View>

          {/* LOADING */}

          {loading ? (
            <View style={styles.loadingContainer}>
              <ActivityIndicator
                size="large"
                color={colors.blue}
              />

              <Text
                style={[
                  styles.loadingText,
                  { color: colors.textMuted },
                ]}
              >
                Loading vehicle details…
              </Text>
            </View>
          ) : data ? (
            <>
              {/* ---------------------------------------------------------- */}
              {/* ACTIVE VEHICLE                                              */}
              {/* ---------------------------------------------------------- */}

              <View style={styles.section}>
                <Text
                  style={[
                    styles.sectionLabel,
                    { color: colors.textSubtle },
                  ]}
                >
                  CURRENT VEHICLE
                </Text>

                <View
                  style={[
                    styles.vehicleCard,
                    {
                      backgroundColor: colors.surface,
                      borderColor: colors.border,
                    },
                  ]}
                >
                  <View style={styles.vehicleCardHeader}>
                    <View
                      style={[
                        styles.vehicleIcon,
                        {
                          backgroundColor: colors.blueSoft,
                        },
                      ]}
                    >
                      <Ionicons
                        name={
                          activeVehicle
                            ? getVehicleIcon(
                                activeVehicle.vehicleType,
                              )
                            : "car-outline"
                        }
                        size={28}
                        color={colors.blue}
                      />
                    </View>

                    {activeVehicle ? (
                      <View
                        style={[
                          styles.statusPill,
                          {
                            backgroundColor: colors.successSoft,
                          },
                        ]}
                      >
                        <View
                          style={[
                            styles.statusDot,
                            {
                              backgroundColor: colors.success,
                            },
                          ]}
                        />

                        <Text
                          style={[
                            styles.statusText,
                            { color: colors.success },
                          ]}
                        >
                          ACTIVE
                        </Text>
                      </View>
                    ) : null}
                  </View>

                  <Text
                    style={[
                      styles.vehicleName,
                      { color: colors.text },
                    ]}
                  >
                    {vehicleTitle}
                  </Text>

                  {activeVehicle?.vehicleModel ? (
                    <Text
                      style={[
                        styles.vehicleDetail,
                        { color: colors.textMuted },
                      ]}
                    >
                      {activeVehicle.vehicleModel}
                    </Text>
                  ) : null}

                  {activeVehicle?.vehicleRegistration ? (
                    <View
                      style={[
                        styles.registrationPlate,
                        {
                          backgroundColor:
                            colors.surfaceSunken,
                          borderColor: colors.border,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.registrationText,
                          { color: colors.text },
                        ]}
                      >
                        {activeVehicle.vehicleRegistration}
                      </Text>
                    </View>
                  ) : null}

                  {activeVehicle ? (
                    <View
                      style={[
                        styles.vehicleFooter,
                        { borderTopColor: colors.divider },
                      ]}
                    >
                      <Text
                        style={[
                          styles.documentSummary,
                          { color: colors.textMuted },
                        ]}
                      >
                        {getDocumentSummary(
                          activeVehicle.documents,
                        )}
                      </Text>
                    </View>
                  ) : (
                    <Text
                      style={[
                        styles.vehicleDetail,
                        { color: colors.textMuted },
                      ]}
                    >
                      There is no approved active vehicle attached to your Runner account.
                    </Text>
                  )}
                </View>
              </View>

              {/* ---------------------------------------------------------- */}
              {/* PENDING REPLACEMENT                                        */}
              {/* ---------------------------------------------------------- */}

              {pendingReplacement ? (
                <View style={styles.section}>
                  <Text
                    style={[
                      styles.sectionLabel,
                      { color: colors.textSubtle },
                    ]}
                  >
                    VEHICLE REPLACEMENT
                  </Text>

                  <View
                    style={[
                      styles.requestCard,
                      {
                        backgroundColor: colors.surface,
                        borderColor: colors.border,
                      },
                    ]}
                  >
                    <View style={styles.requestHeader}>
                      <View style={styles.requestTitleGroup}>
                        <Text
                          style={[
                            styles.requestTitle,
                            { color: colors.text },
                          ]}
                        >
                          {getVehicleName(pendingReplacement)}
                        </Text>

                        <Text
                          style={[
                            styles.requestSubtitle,
                            { color: colors.textMuted },
                          ]}
                        >
                          {pendingReplacement.vehicleModel ||
                            pendingReplacement.vehicleRegistration ||
                            "Replacement vehicle"}
                        </Text>
                      </View>

                      <View
                        style={[
                          styles.statusPill,
                          {
                            backgroundColor:
                              colors.surfaceSunken,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.statusText,
                            {
                              color: getStatusColor(
                                pendingReplacement.status,
                                colors,
                              ),
                            },
                          ]}
                        >
                          {getStatusLabel(
                            pendingReplacement.status,
                          )}
                        </Text>
                      </View>
                    </View>

                    {pendingReplacement.vehicleRegistration ? (
                      <View
                        style={[
                          styles.registrationPlate,
                          {
                            backgroundColor:
                              colors.surfaceSunken,
                            borderColor: colors.border,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.registrationText,
                            { color: colors.text },
                          ]}
                        >
                          {pendingReplacement.vehicleRegistration}
                        </Text>
                      </View>
                    ) : null}

                    <Text
                      style={[
                        styles.documentSummary,
                        { color: colors.textMuted },
                      ]}
                    >
                      {getDocumentSummary(
                        pendingReplacement.documents,
                      )}
                    </Text>

                    {pendingReplacement.reviewReason ? (
                      <View
                        style={[
                          styles.reviewReason,
                          {
                            backgroundColor:
                              colors.surfaceSunken,
                            borderColor: colors.border,
                          },
                        ]}
                      >
                        <View style={styles.reasonHeader}>
                          <Ionicons
                            name="information-circle-outline"
                            size={18}
                            color={colors.warning}
                          />

                          <Text
                            style={[
                              styles.reasonTitle,
                              { color: colors.text },
                            ]}
                          >
                            Operations feedback
                          </Text>
                        </View>

                        <Text
                          style={[
                            styles.reasonText,
                            { color: colors.textMuted },
                          ]}
                        >
                          {pendingReplacement.reviewReason}
                        </Text>
                      </View>
                    ) : null}

                    {pendingReplacement.status ===
                    "changes_required" ? (
                      <Pressable
                        accessibilityRole="button"
                        onPress={handleFixDocuments}
                        style={({ pressed }) => [
                          styles.primaryAction,
                          {
                            backgroundColor: colors.brand,
                            opacity: pressed ? 0.84 : 1,
                          },
                        ]}
                      >
                        <Ionicons
                          name="document-text-outline"
                          size={19}
                          color={colors.onBrand}
                        />

                        <Text
                          style={[
                            styles.primaryActionText,
                            { color: colors.onBrand },
                          ]}
                        >
                          Fix documents
                        </Text>

                        <Ionicons
                          name="arrow-forward"
                          size={19}
                          color={colors.onBrand}
                        />
                      </Pressable>
                    ) : (
                      <View style={styles.waitingNotice}>
                        <Ionicons
                          name="time-outline"
                          size={18}
                          color={colors.blue}
                        />

                        <Text
                          style={[
                            styles.waitingText,
                            { color: colors.textMuted },
                          ]}
                        >
                          Your replacement vehicle is awaiting review. Your current approved vehicle remains active.
                        </Text>
                      </View>
                    )}
                  </View>
                </View>
              ) : null}

              {/* ---------------------------------------------------------- */}
              {/* SAVED VEHICLES                                             */}
              {/* ---------------------------------------------------------- */}

              <View style={styles.section}>
                <View style={styles.sectionHeader}>
                  <View style={styles.sectionHeading}>
                    <Text
                      style={[
                        styles.sectionLabel,
                        { color: colors.textSubtle },
                      ]}
                    >
                      SAVED VEHICLES
                    </Text>

                    <Text
                      style={[
                        styles.sectionDescription,
                        { color: colors.textMuted },
                      ]}
                    >
                      Previously registered vehicles.
                    </Text>
                  </View>

                  <View
                    style={[
                      styles.countPill,
                      {
                        backgroundColor: colors.blueSoft,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.countText,
                        { color: colors.blue },
                      ]}
                    >
                      {savedVehicles.length}
                    </Text>
                  </View>
                </View>

                {savedVehicles.length === 0 ? (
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
                      name="car-outline"
                      size={25}
                      color={colors.iconMuted}
                    />

                    <Text
                      style={[
                        styles.emptyTitle,
                        { color: colors.text },
                      ]}
                    >
                      No saved vehicles yet
                    </Text>

                    <Text
                      style={[
                        styles.emptyDescription,
                        { color: colors.textMuted },
                      ]}
                    >
                      Previously approved vehicles will appear here when you replace or change your active vehicle.
                    </Text>
                  </View>
                ) : (
                  savedVehicles.map((vehicle) => {
                    const isReactivating =
                      reactivatingVehicleId === vehicle.id;

                    const anotherVehicleIsReactivating =
                      reactivatingVehicleId !== null &&
                      !isReactivating;

                    const vehicleStatusColor =
                      getStatusColor(
                        vehicle.status,
                        colors,
                      );

                    return (
                      <View
                        key={vehicle.id}
                        style={[
                          styles.savedVehicleCard,
                          {
                            backgroundColor: colors.surface,
                            borderColor: colors.border,
                          },
                        ]}
                      >
                        <View style={styles.savedVehicleHeader}>
                          <View
                            style={[
                              styles.vehicleIconSmall,
                              {
                                backgroundColor: colors.blueSoft,
                              },
                            ]}
                          >
                            <Ionicons
                              name={getVehicleIcon(
                                vehicle.vehicleType,
                              )}
                              size={23}
                              color={colors.blue}
                            />
                          </View>

                          <View style={styles.savedVehicleCopy}>
                            <Text
                              style={[
                                styles.savedVehicleName,
                                { color: colors.text },
                              ]}
                            >
                              {getVehicleName(vehicle)}
                            </Text>

                            <Text
                              style={[
                                styles.savedVehicleDetail,
                                { color: colors.textMuted },
                              ]}
                            >
                              {vehicle.vehicleModel ||
                                vehicle.vehicleRegistration ||
                                "Saved vehicle"}
                            </Text>
                          </View>

                          <View
                            style={[
                              styles.statusPill,
                              {
                                backgroundColor:
                                  colors.surfaceSunken,
                              },
                            ]}
                          >
                            <Text
                              style={[
                                styles.statusText,
                                {
                                  color: vehicleStatusColor,
                                },
                              ]}
                            >
                              {getStatusLabel(
                                vehicle.status,
                              )}
                            </Text>
                          </View>
                        </View>

                        {vehicle.vehicleRegistration ? (
                          <View
                            style={[
                              styles.registrationPlate,
                              {
                                backgroundColor:
                                  colors.surfaceSunken,
                                borderColor: colors.border,
                              },
                            ]}
                          >
                            <Text
                              style={[
                                styles.registrationText,
                                { color: colors.text },
                              ]}
                            >
                              {vehicle.vehicleRegistration}
                            </Text>
                          </View>
                        ) : null}

                        <View
                          style={[
                            styles.savedVehicleMeta,
                            { borderTopColor: colors.divider },
                          ]}
                        >
                          <Text
                            style={[
                              styles.documentSummary,
                              { color: colors.textMuted },
                            ]}
                          >
                            {getDocumentSummary(
                              vehicle.documents,
                            )}
                          </Text>

                          {vehicle.approvedAt ? (
                            <Text
                              style={[
                                styles.savedDate,
                                { color: colors.textMuted },
                              ]}
                            >
                              Approved {getFormattedDate(
                                vehicle.approvedAt,
                              )}
                            </Text>
                          ) : null}
                        </View>

                        {vehicle.canReactivate ? (
                          <Pressable
                            accessibilityRole="button"
                            accessibilityState={{
                              disabled:
                                isReactivating ||
                                anotherVehicleIsReactivating,
                            }}
                            disabled={
                              isReactivating ||
                              anotherVehicleIsReactivating
                            }
                            onPress={() =>
                              void handleReactivateVehicle(
                                vehicle.id,
                              )
                            }
                            style={({ pressed }) => [
                              styles.secondaryAction,
                              {
                                borderColor: colors.borderStrong,
                                backgroundColor: colors.surface,
                                opacity:
                                  pressed ||
                                  isReactivating ||
                                  anotherVehicleIsReactivating
                                    ? 0.65
                                    : 1,
                              },
                            ]}
                          >
                            {isReactivating ? (
                              <ActivityIndicator
                                size="small"
                                color={colors.blue}
                              />
                            ) : (
                              <Ionicons
                                name="refresh-circle-outline"
                                size={19}
                                color={colors.blue}
                              />
                            )}

                            <Text
                              style={[
                                styles.secondaryActionText,
                                { color: colors.blue },
                              ]}
                            >
                              {isReactivating
                                ? "Reactivating…"
                                : "Reactivate vehicle"}
                            </Text>
                          </Pressable>
                        ) : vehicle.reactivationBlockReason ? (
                          <View style={styles.blockReason}>
                            <Ionicons
                              name="information-circle-outline"
                              size={16}
                              color={colors.textMuted}
                            />

                            <Text
                              style={[
                                styles.blockReasonText,
                                { color: colors.textMuted },
                              ]}
                            >
                              {vehicle.reactivationBlockReason}
                            </Text>
                          </View>
                        ) : null}
                      </View>
                    );
                  })
                )}
              </View>

              {/* ---------------------------------------------------------- */}
              {/* REPLACEMENT REQUEST HISTORY                                */}
              {/* ---------------------------------------------------------- */}

              <View style={styles.section}>
                <View style={styles.sectionHeading}>
                  <Text
                    style={[
                      styles.sectionLabel,
                      { color: colors.textSubtle },
                    ]}
                  >
                    REPLACEMENT HISTORY
                  </Text>

                  <Text
                    style={[
                      styles.sectionDescription,
                      { color: colors.textMuted },
                    ]}
                  >
                    Your previous vehicle replacement requests.
                  </Text>
                </View>

                {previousReplacementRequests.length === 0 ? (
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
                      name="document-text-outline"
                      size={24}
                      color={colors.iconMuted}
                    />

                    <Text
                      style={[
                        styles.emptyTitle,
                        { color: colors.text },
                      ]}
                    >
                      No previous requests
                    </Text>

                    <Text
                      style={[
                        styles.emptyDescription,
                        { color: colors.textMuted },
                      ]}
                    >
                      Completed replacement requests will appear here.
                    </Text>
                  </View>
                ) : (
                  previousReplacementRequests.map(
                    (request) => {
                      const requestColor = getStatusColor(
                        request.status,
                        colors,
                      );

                      return (
                        <View
                          key={request.id}
                          style={[
                            styles.historyCard,
                            {
                              backgroundColor: colors.surface,
                              borderColor: colors.border,
                            },
                          ]}
                        >
                          <View style={styles.historyHeader}>
                            <View style={styles.historyCopy}>
                              <Text
                                style={[
                                  styles.historyTitle,
                                  { color: colors.text },
                                ]}
                              >
                                {getVehicleName(request)}
                              </Text>

                              <Text
                                style={[
                                  styles.savedVehicleDetail,
                                  { color: colors.textMuted },
                                ]}
                              >
                                {request.vehicleModel ||
                                  request.vehicleRegistration ||
                                  "Replacement request"}
                              </Text>
                            </View>

                            <View
                              style={[
                                styles.statusPill,
                                {
                                  backgroundColor:
                                    colors.surfaceSunken,
                                },
                              ]}
                            >
                              <Text
                                style={[
                                  styles.statusText,
                                  { color: requestColor },
                                ]}
                              >
                                {getStatusLabel(
                                  request.status,
                                )}
                              </Text>
                            </View>
                          </View>

                          <Text
                            style={[
                              styles.documentSummary,
                              { color: colors.textMuted },
                            ]}
                          >
                            {getDocumentSummary(
                              request.documents,
                            )}
                          </Text>

                          {request.reviewReason ? (
                            <Text
                              style={[
                                styles.historyReason,
                                { color: colors.textMuted },
                              ]}
                            >
                              Operations feedback: {request.reviewReason}
                            </Text>
                          ) : null}

                          <Text
                            style={[
                              styles.savedDate,
                              { color: colors.textMuted },
                            ]}
                          >
                            Submitted {getFormattedDate(
                              request.createdAt,
                            )}
                          </Text>
                        </View>
                      );
                    },
                  )
                )}
              </View>
            </>
          ) : (
            /* ------------------------------------------------------------ */
            /* ERROR STATE                                                  */
            /* ------------------------------------------------------------ */

            <View style={styles.retryContainer}>
              <Ionicons
                name="car-outline"
                size={34}
                color={colors.iconMuted}
              />

              <Text
                style={[
                  styles.retryTitle,
                  { color: colors.text },
                ]}
              >
                Vehicle details unavailable
              </Text>

              <Pressable
                accessibilityRole="button"
                onPress={() =>
                  setReloadKey((current) => current + 1)
                }
                style={({ pressed }) => [
                  styles.retryButton,
                  {
                    backgroundColor: colors.brand,
                    opacity: pressed ? 0.84 : 1,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.retryButtonText,
                    { color: colors.onBrand },
                  ]}
                >
                  Try again
                </Text>
              </Pressable>
            </View>
          )}
        </ScrollView>

        {/* BOTTOM ACTION */}

        <View
          style={[
            styles.footer,
            {
              backgroundColor: colors.paper,
              borderTopColor: colors.divider,
              paddingBottom:
                insets.bottom + runnerSpacing.md,
            },
          ]}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Add new vehicle"
            accessibilityState={{
              disabled: loading || !data,
            }}
            disabled={loading || !data}
            onPress={handleAddVehicle}
            style={({ pressed }) => [
              styles.addButton,
              {
                backgroundColor: colors.brand,
                opacity:
                  loading || !data
                    ? 0.48
                    : pressed
                      ? 0.86
                      : 1,
              },
            ]}
          >
            <Ionicons
              name="add"
              size={23}
              color={colors.onBrand}
            />

            <Text
              style={[
                styles.addButtonText,
                { color: colors.onBrand },
              ]}
            >
              Add new vehicle
            </Text>

            <Ionicons
              name="arrow-forward"
              size={20}
              color={colors.onBrand}
            />
          </Pressable>
        </View>
      </KeyboardAvoidingView>
    </View>
  );
}

/* -------------------------------------------------------------------------- */
/* STYLES                                                                     */
/* -------------------------------------------------------------------------- */

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },

  keyboardContainer: {
    flex: 1,
  },

  scroll: {
    flex: 1,
  },

  content: {
    flexGrow: 1,
    paddingHorizontal: runnerSpacing.lg,
    gap: runnerSpacing.xl,
  },

  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: runnerSpacing.md,
  },

  backButton: {
    width: runnerTouchTargets.minimum,
    height: runnerTouchTargets.minimum,
    borderRadius: runnerRadii.md,
    backgroundColor: "#00061D",
    alignItems: "center",
    justifyContent: "center",
  },

  headerText: {
    flex: 1,
    gap: runnerSpacing.xxs,
  },

  title: {
    fontSize: runnerTypography.title,
    lineHeight: 29,
    fontWeight: runnerTypography.fontWeight.bold,
  },

  subtitle: {
    fontSize: runnerTypography.bodySmall,
    lineHeight: 22,
  },

  section: {
    gap: runnerSpacing.md,
    marginTop: runnerSpacing.md,
  },

  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },

  sectionHeading: {
    flex: 1,
    gap: runnerSpacing.xxs,
  },

  sectionLabel: {
    fontSize: runnerTypography.caption,
    lineHeight: 19,
    fontWeight: runnerTypography.fontWeight.bold,
    letterSpacing: 1,
  },

  sectionDescription: {
    fontSize: runnerTypography.bodySmall,
    lineHeight: 19,
  },

  vehicleCard: {
    borderWidth: 1,
    borderRadius: runnerRadii.xl,
    padding: runnerSpacing.lg,
    gap: runnerSpacing.sm,
  },

  vehicleCardHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },

  vehicleIcon: {
    width: 56,
    height: 56,
    borderRadius: runnerRadii.lg,
    alignItems: "center",
    justifyContent: "center",
  },

  vehicleIconSmall: {
    width: 46,
    height: 46,
    borderRadius: runnerRadii.md,
    alignItems: "center",
    justifyContent: "center",
  },

  statusPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: runnerSpacing.xxs,
    borderRadius: runnerRadii.pill,
    paddingHorizontal: runnerSpacing.md,
    paddingVertical: runnerSpacing.xs,
  },

  statusDot: {
    width: 8,
    height: 8,
    borderRadius: runnerRadii.pill,
  },

  statusText: {
    fontSize: 9,
    lineHeight: 15,
    fontWeight: runnerTypography.fontWeight.bold,
    letterSpacing: 0.55,
  },

  vehicleName: {
    fontSize: runnerTypography.subtitle,
    lineHeight: 27,
    fontWeight: runnerTypography.fontWeight.bold,
    marginTop: runnerSpacing.sm,
  },

  vehicleDetail: {
    fontSize: runnerTypography.body,
    lineHeight: 24,
  },

  registrationPlate: {
    alignSelf: "flex-start",
    borderWidth: 1,
    borderRadius: runnerRadii.sm,
    paddingHorizontal: runnerSpacing.md,
    paddingVertical: runnerSpacing.xs,
    marginTop: runnerSpacing.xs,
  },

  registrationText: {
    fontSize: runnerTypography.body,
    lineHeight: 22,
    fontWeight: runnerTypography.fontWeight.bold,
    letterSpacing: 1.2,
  },

  vehicleFooter: {
    borderTopWidth: StyleSheet.hairlineWidth,
    marginTop: runnerSpacing.md,
    paddingTop: runnerSpacing.md,
  },

  documentSummary: {
    fontSize: 11,
    lineHeight: 17,
    fontWeight: "600",
  },

  requestCard: {
    borderWidth: 1,
    borderRadius: runnerRadii.lg,
    padding: runnerSpacing.md,
    gap: runnerSpacing.md,
  },

  requestHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: runnerSpacing.sm,
  },

  requestTitleGroup: {
    flex: 1,
    gap: runnerSpacing.xxs,
  },

  requestTitle: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "800",
  },

  requestSubtitle: {
    fontSize: 12,
    lineHeight: 18,
  },

  reviewReason: {
    borderWidth: 1,
    borderRadius: runnerRadii.md,
    padding: runnerSpacing.md,
    gap: runnerSpacing.sm,
  },

  reasonHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: runnerSpacing.xs,
  },

  reasonTitle: {
    fontSize: 12,
    fontWeight: "800",
  },

  reasonText: {
    fontSize: 12,
    lineHeight: 19,
  },

  waitingNotice: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: runnerSpacing.sm,
    paddingTop: runnerSpacing.xs,
  },

  waitingText: {
    flex: 1,
    fontSize: 12,
    lineHeight: 19,
  },

  primaryAction: {
    minHeight: runnerTouchTargets.primary,
    borderRadius: runnerRadii.md,
    paddingHorizontal: runnerSpacing.md,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: runnerSpacing.sm,
  },

  primaryActionText: {
    flex: 1,
    fontSize: 13,
    fontWeight: "900",
  },

  countPill: {
    minWidth: 34,
    borderRadius: runnerRadii.pill,
    paddingHorizontal: runnerSpacing.sm,
    paddingVertical: runnerSpacing.xs,
    alignItems: "center",
  },

  countText: {
    fontSize: 12,
    fontWeight: "900",
  },

  emptyCard: {
    borderWidth: 1,
    borderRadius: runnerRadii.lg,
    padding: runnerSpacing.lg,
    alignItems: "center",
    gap: runnerSpacing.sm,
  },

  emptyTitle: {
    fontSize: 14,
    fontWeight: "800",
    textAlign: "center",
  },

  emptyDescription: {
    fontSize: 12,
    lineHeight: 19,
    textAlign: "center",
  },

  savedVehicleCard: {
    borderWidth: 1,
    borderRadius: runnerRadii.lg,
    padding: runnerSpacing.md,
    gap: runnerSpacing.md,
  },

  savedVehicleHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: runnerSpacing.sm,
  },

  savedVehicleCopy: {
    flex: 1,
    gap: runnerSpacing.xxs,
  },

  savedVehicleName: {
    fontSize: 13,
    fontWeight: "800",
    lineHeight: 19,
  },

  savedVehicleDetail: {
    fontSize: 11,
    lineHeight: 17,
  },

  savedVehicleMeta: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: runnerSpacing.sm,
    gap: runnerSpacing.xs,
  },

  savedDate: {
    fontSize: 10.5,
    lineHeight: 16,
  },

  secondaryAction: {
    minHeight: runnerTouchTargets.primary,
    borderWidth: 1,
    borderRadius: runnerRadii.md,
    paddingHorizontal: runnerSpacing.md,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: runnerSpacing.sm,
  },

  secondaryActionText: {
    fontSize: 12,
    fontWeight: "800",
  },

  blockReason: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: runnerSpacing.xs,
  },

  blockReasonText: {
    flex: 1,
    fontSize: 11,
    lineHeight: 17,
  },

  historyCard: {
    borderWidth: 1,
    borderRadius: runnerRadii.lg,
    padding: runnerSpacing.md,
    gap: runnerSpacing.sm,
  },

  historyHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: runnerSpacing.sm,
  },

  historyCopy: {
    flex: 1,
    gap: runnerSpacing.xxs,
  },

  historyTitle: {
    fontSize: 13,
    fontWeight: "800",
    lineHeight: 19,
  },

  historyReason: {
    fontSize: 11,
    lineHeight: 18,
  },

  loadingContainer: {
    flex: 1,
    minHeight: 220,
    alignItems: "center",
    justifyContent: "center",
    gap: runnerSpacing.md,
  },

  loadingText: {
    fontSize: runnerTypography.body,
    lineHeight: 23,
  },

  retryContainer: {
    flex: 1,
    minHeight: 220,
    alignItems: "center",
    justifyContent: "center",
    gap: runnerSpacing.lg,
  },

  retryTitle: {
    fontSize: runnerTypography.body,
    lineHeight: 24,
    fontWeight: runnerTypography.fontWeight.semibold,
    textAlign: "center",
  },

  retryButton: {
    minHeight: runnerTouchTargets.minimum,
    minWidth: 140,
    borderRadius: runnerRadii.md,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: runnerSpacing.lg,
  },

  retryButtonText: {
    fontSize: runnerTypography.body,
    lineHeight: 22,
    fontWeight: runnerTypography.fontWeight.bold,
  },

  footer: {
    paddingHorizontal: runnerSpacing.lg,
    paddingTop: runnerSpacing.md,
    borderTopWidth: StyleSheet.hairlineWidth,
  },

  addButton: {
    minHeight: runnerTouchTargets.primary,
    borderRadius: runnerRadii.lg,
    paddingHorizontal: runnerSpacing.lg,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: runnerSpacing.sm,
  },

  addButtonText: {
    flex: 1,
    fontSize: runnerTypography.body,
    lineHeight: 23,
    fontWeight: runnerTypography.fontWeight.bold,
  },
});