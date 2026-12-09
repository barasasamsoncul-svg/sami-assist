import {
  Alert,
  Animated,
  Linking,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type ViewStyle,
} from "react-native";
import { useCallback, useEffect, useState } from "react";
import { Ionicons, MaterialCommunityIcons } from "@expo/vector-icons";

import { SaMiMapboxView } from "../../../../modules/sami-mapbox/src";
import { styles as dashboardStyles } from "../styles";
import { IconButton } from "./RunnerDashboardPrimitives";
import type { useRunnerDashboard } from "../useRunnerDashboard";
import { RunnerDashboardGoogleMap } from "./RunnerDashboardGoogleMap";
import type { NavigationMode } from "../types";
import type { RunnerDashboardSection } from "@/components/RunnerDashboardChrome";

type Props = {
  dashboard: ReturnType<typeof useRunnerDashboard>;
  errandPanelHeight?: Animated.Value;
};

const WHITE = "#FFFFFF";

function navigationControlStyle(pressed: boolean, navy: string): ViewStyle {
  return {
    width: 48,
    height: 48,
    borderRadius: 24,
    borderWidth: 1,
    borderColor: navy,
    backgroundColor: navy,
    alignItems: "center",
    justifyContent: "center",
    opacity: pressed ? 0.72 : 1,
    elevation: 8,
    shadowColor: "#000000",
    shadowOpacity: 0.28,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
  };
}

export function RunnerDashboardMapLayer({
  dashboard,
  errandPanelHeight,
}: Props) {
  const {
    colors,
    mode,
    insets,
    authorized,
    activeRouteTarget,
    activeJob,
    incomingRouteTarget,
    showIncomingErrand,
    activeJobIsTrackable,
    voiceGuidanceMuted,
    setVoiceGuidanceMuted,
    northUp,
    setNorthUp,
    routePreference,
    nearbyNavigationReports,
    reportNavigationIssue,
    location,
    locationQualityLabel,
    locationAccuracyLabel,
    workspaceExpanded,
    locationBusy,
    setCameraFollowing,
    locateMe,
    mapScreenActive,
    mapStyleURL,
    mapStylePreset,
    navigationActive,
    cameraFollowing,
    mapCameraRef,
    rememberMapCamera,
    mapRecenterRequestId,
    setMapRecenterRequestId,
    displayCoordinates,
    isOnline,
    setMapReady,
    setMapError,
    setNavigationMode,
    navigationCameraState,
    setNavigationCameraState,
    setRouteState,
    setVoiceInstruction,
    openDashboardSection,
    routeProfile,
    mapOverviewRequestId,
    setMapOverviewRequestId,
  } = dashboard;

  const [navigationMenuOpen, setNavigationMenuOpen] = useState(false);

  const resumeNavigationFollowing = useCallback(() => {
    setCameraFollowing(true);
    setMapRecenterRequestId((current) => current + 1);
  }, [setCameraFollowing, setMapRecenterRequestId]);

  // An accepted errand takes priority over an incoming preview. Incoming
  // assignments preview their pickup destination without starting guidance.
  const incomingPreviewActive = Boolean(
    showIncomingErrand && incomingRouteTarget && !activeJobIsTrackable,
  );
  const mapboxShouldRender = Boolean(
    activeJob || activeJobIsTrackable || showIncomingErrand,
  );
  const routeTarget = activeRouteTarget ??
    (incomingPreviewActive ? incomingRouteTarget : null);

  const mapNavigationActive = Boolean(
    navigationActive &&
      activeJobIsTrackable &&
      activeRouteTarget &&
      !incomingPreviewActive,
  );

  const isNavigationCameraOverview =
    navigationCameraState === "OVERVIEW" ||
    navigationCameraState === "TRANSITION_TO_OVERVIEW";

  useEffect(() => {
    if (!mapNavigationActive) setNavigationMenuOpen(false);
  }, [mapNavigationActive]);

  // Every React Native floating control tracks the animated sheet height.
  // The Mapbox compass is positioned by its existing native Mapbox control.
  const panelBottom = (offset: number) =>
    errandPanelHeight
      ? Animated.add(errandPanelHeight, offset)
      : insets.bottom + offset;

  const mapCameraMode = activeRouteTarget
    ? "navigation"
    : incomingPreviewActive
      ? "free"
      : navigationActive || cameraFollowing
        ? "follow"
        : "free";

  const mapRoutePreviewMode = incomingPreviewActive
    ? "incoming"
    : activeRouteTarget?.stage === "pickup"
      ? "pickup"
      : "default";

  const hasCompassHeading = Boolean(
    location?.compassHeading != null &&
      Number.isFinite(location.compassHeading) &&
      location.compassHeading >= 0 &&
      location.compassHeading < 360,
  );

  const openGoogleMaps = useCallback(() => {
    if (!routeTarget) {
      Alert.alert(
        "Destination unavailable",
        "There is no active errand destination to open.",
      );
      return;
    }

    const destination = `${routeTarget.latitude},${routeTarget.longitude}`;
    const cycling = routeProfile === "cycling";
    const travelMode = cycling ? "bicycling" : "driving";
    const nativeMode = cycling ? "b" : "d";
    const url = Platform.OS === "android"
      ? `google.navigation:q=${destination}&mode=${nativeMode}`
      : `https://www.google.com/maps/dir/?api=1&destination=${destination}&travelmode=${travelMode}`;
    const fallbackUrl =
      `https://www.google.com/maps/dir/?api=1&destination=${destination}&travelmode=${travelMode}`;

    void Linking.openURL(url).catch(() => {
      void Linking.openURL(fallbackUrl).catch(() => {
        Alert.alert(
          "Google Maps unavailable",
          "Google Maps could not be opened on this device.",
        );
      });
    });
  }, [routeTarget, routeProfile]);

  const callCustomer = useCallback(() => {
    const phone = activeJob?.customerPhone?.trim();
    if (!phone) {
      Alert.alert(
        "Customer phone unavailable",
        "A contact number has not been provided for this errand.",
      );
      return;
    }
    void Linking.openURL(`tel:${phone}`).catch(() => {
      Alert.alert(
        "Call unavailable",
        "Your device could not open the phone dialer.",
      );
    });
  }, [activeJob?.customerPhone]);

  const showNearbyReports = useCallback(() => {
    const summary = nearbyNavigationReports.length
      ? nearbyNavigationReports
          .slice(0, 4)
          .map((report) => {
            const label = report.category.replace(/_/g, " ");
            const distance = report.distanceMeters < 1000
              ? `${Math.round(report.distanceMeters / 10) * 10} m`
              : `${(report.distanceMeters / 1000).toFixed(1)} km`;
            return `${label} · ${distance} away`;
          })
          .join("\n")
      : "No nearby road reports have been received.";

    Alert.alert("Nearby road reports", summary, [
      {
        text: "Report an issue",
        onPress: () => {
          Alert.alert("Report a road issue", "Choose what you can see ahead.", [
            {
              text: "Accident",
              onPress: () => {
                void reportNavigationIssue("accident").catch((error) => {
                  Alert.alert(
                    "Report not sent",
                    error instanceof Error ? error.message : "Try again.",
                  );
                });
              },
            },
            {
              text: "Road hazard",
              onPress: () => {
                void reportNavigationIssue("road_hazard").catch((error) => {
                  Alert.alert(
                    "Report not sent",
                    error instanceof Error ? error.message : "Try again.",
                  );
                });
              },
            },
            {
              text: "Road closure",
              onPress: () => {
                void reportNavigationIssue("road_closure").catch((error) => {
                  Alert.alert(
                    "Report not sent",
                    error instanceof Error ? error.message : "Try again.",
                  );
                });
              },
            },
            {
              text: "Heavy traffic",
              onPress: () => {
                void reportNavigationIssue("heavy_traffic").catch((error) => {
                  Alert.alert(
                    "Report not sent",
                    error instanceof Error ? error.message : "Try again.",
                  );
                });
              },
            },
            { text: "Cancel", style: "cancel" },
          ]);
        },
      },
      { text: "Close", style: "cancel" },
    ]);
  }, [nearbyNavigationReports, reportNavigationIssue]);

  const speedKmh =
    typeof location?.speedMetersPerSecond === "number" &&
    Number.isFinite(location.speedMetersPerSecond)
      ? Math.round(Math.max(0, location.speedMetersPerSecond) * 3.6)
      : 0;

  return (
    <View
      pointerEvents="box-none"
      style={[
        StyleSheet.absoluteFill,
        mapNavigationActive ? { zIndex: 30 } : undefined,
      ]}
    >
      {mapboxShouldRender ? (
        <Animated.View
          style={[
            StyleSheet.absoluteFill,
            errandPanelHeight ? { bottom: errandPanelHeight } : undefined,
          ]}
        >
          <SaMiMapboxView
            style={StyleSheet.absoluteFill}
            accessToken={
              process.env.EXPO_PUBLIC_MAPBOX_ACCESS_TOKEN?.trim() ?? ""
            }
            mapStyleURL={mapStyleURL}
            mapStylePreset={mapStylePreset}
            initialLatitude={mapCameraRef.current.latitude}
            initialLongitude={mapCameraRef.current.longitude}
            initialZoom={mapCameraRef.current.zoom}
            initialBearing={mapCameraRef.current.bearing}
            showUserLocation={Boolean(location)}
            hasUserLocation={Boolean(location)}
            userLatitude={location?.latitude ?? displayCoordinates.latitude}
            userLongitude={location?.longitude ?? displayCoordinates.longitude}
            userBearing={location?.bearing ?? 0}
            userSpeedMetersPerSecond={location?.speedMetersPerSecond ?? 0}
            userHorizontalAccuracyMeters={
              location?.horizontalAccuracyMeters ?? 0
            }
            userLocationTimestamp={location?.timestamp ?? 0}
            hasUserBearing={location?.bearing != null}
            userCompassHeading={
              hasCompassHeading ? location?.compassHeading ?? undefined : undefined
            }
            hasUserCompassHeading={hasCompassHeading}
            userCompassCalibration={location?.compassCalibration ?? undefined}
            userCompassTimestamp={location?.compassTimestamp ?? undefined}
            recenterRequestId={mapRecenterRequestId}
            overviewRequestId={mapOverviewRequestId}
            northUp={northUp}
            showCompass={true}
            showScaleBar={false}
            screenActive={mapScreenActive}
            navigationActive={mapNavigationActive}
            cameraMode={mapCameraMode}
            puckBearing="course"
            locationPulsingEnabled={Boolean(isOnline && authorized)}
            hasRouteDestination={Boolean(authorized && routeTarget)}
            routeDestinationLatitude={routeTarget?.latitude ?? 0}
            routeDestinationLongitude={routeTarget?.longitude ?? 0}
            routeDestinationLabel={routeTarget?.label ?? ""}
            routeProfile={routeProfile}
            {...(Platform.OS === "android" ? { routePreference } : {})}
            routePreviewMode={mapRoutePreviewMode}
            voiceGuidanceMuted={voiceGuidanceMuted}
            onMapReady={() => {
              setMapReady(true);
              setMapError("");
            }}
            onCameraChanged={(event) => {
              rememberMapCamera(event.nativeEvent);
            }}
            onMapError={(event) => {
              // A transient map or tile failure must not interrupt the Runner's
              // dashboard or incoming errand flow.
              setMapError(event.nativeEvent.message);
            }}
            onNavigationStatusChanged={(event) => {
              setNavigationMode(event.nativeEvent.mode as NavigationMode);
              const cameraState = event.nativeEvent.cameraState;
              if (cameraState) setNavigationCameraState(cameraState);
              if (typeof event.nativeEvent.northUp === "boolean") {
                setNorthUp(event.nativeEvent.northUp);
              }
            }}
            onRouteChanged={(event) => setRouteState(event.nativeEvent)}
            onVoiceInstructionChanged={(event) =>
              setVoiceInstruction(event.nativeEvent)
            }
          />
        </Animated.View>
      ) : (
        <RunnerDashboardGoogleMap
          location={location}
          fallbackCoordinates={displayCoordinates}
          cameraFollowing={cameraFollowing}
          recenterRequestId={mapRecenterRequestId}
          screenActive={mapScreenActive}
          isOnline={Boolean(isOnline && authorized)}
          isDark={mode === "dark"}
          onCameraFollowInterrupted={() => setCameraFollowing(false)}
          onMapReady={() => {
            setMapReady(true);
            setMapError("");
          }}
        />
      )}

      {mapNavigationActive ? (
        <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>
          {/* Customer contact and Runner menu flank the centred ETA row. */}
          <Animated.View
            style={[
              styles.controlAnchor,
              { left: 12, bottom: panelBottom(-75), zIndex: 32 },
            ]}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Call customer"
              onPress={callCustomer}
              style={({ pressed }) => navigationControlStyle(pressed, colors.navy)}
            >
              <Ionicons name="call" size={21} color={WHITE} />
            </Pressable>
          </Animated.View>

          <Animated.View
            style={[
              styles.controlAnchor,
              { right: 12, bottom: panelBottom(-75), zIndex: 32 },
            ]}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Open Runner menu"
              onPress={() => setNavigationMenuOpen(true)}
              style={({ pressed }) => navigationControlStyle(pressed, colors.navy)}
            >
              <Ionicons name="menu" size={25} color={WHITE} />
            </Pressable>
          </Animated.View>

          <Modal
            visible={navigationMenuOpen}
            transparent
            animationType="fade"
            statusBarTranslucent
            onRequestClose={() => setNavigationMenuOpen(false)}
          >
            <View style={styles.menuBackdrop}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Close Runner menu"
                onPress={() => setNavigationMenuOpen(false)}
                style={StyleSheet.absoluteFill}
              />
              <View
                style={[
                  styles.menuPanel,
                  {
                    paddingTop: insets.top + 22,
                    paddingBottom: Math.max(insets.bottom, 18),
                    backgroundColor: colors.surface,
                    borderColor: colors.border,
                  },
                ]}
              >
                <View style={styles.menuHeader}>
                  <View style={styles.menuHeadingCopy}>
                    <Text style={[styles.menuTitle, { color: colors.text }]}>SaMi Runner</Text>
                    <Text style={[styles.menuSubtitle, { color: colors.textMuted }]}>Runner menu</Text>
                  </View>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Close Runner menu"
                    onPress={() => setNavigationMenuOpen(false)}
                    hitSlop={10}
                    style={[
                      styles.menuCloseButton,
                      { backgroundColor: colors.paper, borderColor: colors.border },
                    ]}
                  >
                    <Ionicons name="close" size={22} color={colors.text} />
                  </Pressable>
                </View>

                <View style={[styles.menuDivider, { backgroundColor: colors.border }]} />

                {([
                  ["performance", "Performance", "speedometer-outline"],
                  ["earnings", "Earnings", "wallet-outline"],
                  ["settings", "Settings", "settings-outline"],
                  ["privacy", "Privacy", "shield-checkmark-outline"],
                  ["menu", "Runner profile & account", "person-circle-outline"],
                  ["help", "Help & support", "headset-outline"],
                ] as const).map(([section, label, iconName]) => (
                  <Pressable
                    key={section}
                    accessibilityRole="button"
                    onPress={() => {
                      setNavigationMenuOpen(false);
                      openDashboardSection(section as RunnerDashboardSection);
                    }}
                    style={({ pressed }) => [
                      styles.menuItem,
                      { backgroundColor: pressed ? colors.paper : "transparent" },
                    ]}
                  >
                    <Ionicons name={iconName} size={22} color={colors.textMuted} />
                    <Text style={[styles.menuItemText, { color: colors.text }]}>{label}</Text>
                    <Ionicons name="chevron-forward" size={17} color={colors.textSubtle} />
                  </Pressable>
                ))}
              </View>
            </View>
          </Modal>

          {/* Live speed is a read-only instrument, not an inert button. */}
          <Animated.View
            pointerEvents="none"
            style={[
              styles.speedometer,
              {
                left: 12,
                bottom: panelBottom(64),
                backgroundColor: colors.navy,
                borderColor: colors.navy,
              },
            ]}
          >
            <MaterialCommunityIcons name="speedometer" size={20} color={WHITE} />
            <Text style={styles.speedValue}>{speedKmh}</Text>
            <Text style={styles.speedUnit}>km/h</Text>
          </Animated.View>

          {/* Left control: route overview / resume live navigation. */}
          <Animated.View
            style={[
              styles.controlAnchor,
              { left: 12, bottom: panelBottom(8), zIndex: 24 },
            ]}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={
                isNavigationCameraOverview
                  ? "Return to live navigation"
                  : "Show complete route overview"
              }
              onPress={() => {
                if (isNavigationCameraOverview) {
                  resumeNavigationFollowing();
                } else {
                  setMapOverviewRequestId((current) => current + 1);
                }
              }}
              style={({ pressed }) => navigationControlStyle(pressed, colors.navy)}
            >
              {isNavigationCameraOverview ? (
                <Ionicons name="navigate" size={22} color={WHITE} />
              ) : (
                <MaterialCommunityIcons name="map-marker-path" size={25} color={WHITE} />
              )}
            </Pressable>
          </Animated.View>

          {/* Right stack: locate, report, native compass, sound, Maps shortcut.
              The native compass sits between report and sound; it is enabled
              using the already-existing showCompass prop above. */}
          <Animated.View
            style={[
              styles.controlAnchor,
              { right: 12, bottom: panelBottom(8), zIndex: 24 },
            ]}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Locate me and resume navigation following"
              onPress={resumeNavigationFollowing}
              style={({ pressed }) => navigationControlStyle(pressed, colors.navy)}
            >
              <Ionicons name="locate" size={24} color={WHITE} />
            </Pressable>
          </Animated.View>

          <Animated.View
            style={[
              styles.controlAnchor,
              { right: 12, bottom: panelBottom(64), zIndex: 24 },
            ]}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Report a navigation issue. ${nearbyNavigationReports.length} nearby reports.`}
              onPress={showNearbyReports}
              style={({ pressed }) => navigationControlStyle(pressed, colors.navy)}
            >
              <MaterialCommunityIcons name="alert-circle-outline" size={24} color={WHITE} />
              {nearbyNavigationReports.length > 0 ? (
                <View style={[styles.reportCount, { backgroundColor: colors.danger }]}>
                  <Text style={[styles.reportCountText, { color: colors.onDanger }]}>
                    {Math.min(nearbyNavigationReports.length, 9)}
                  </Text>
                </View>
              ) : null}
            </Pressable>
          </Animated.View>

          {/* Keep sound clear of the native compass' existing Mapbox position. */}
          <Animated.View
            style={[
              styles.controlAnchor,
              { right: 12, bottom: panelBottom(176), zIndex: 24 },
            ]}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={
                voiceGuidanceMuted ? "Unmute voice navigation" : "Mute voice navigation"
              }
              accessibilityState={{ selected: voiceGuidanceMuted }}
              onPress={() => setVoiceGuidanceMuted((current) => !current)}
              style={({ pressed }) => navigationControlStyle(pressed, colors.navy)}
            >
              <Ionicons
                name={voiceGuidanceMuted ? "volume-mute" : "volume-high"}
                size={23}
                color={WHITE}
              />
            </Pressable>
          </Animated.View>

          <Animated.View
            style={[
              styles.controlAnchor,
              { right: 12, bottom: panelBottom(232), zIndex: 24 },
            ]}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Open active errand destination in Google Maps"
              disabled={!routeTarget}
              onPress={openGoogleMaps}
              style={({ pressed }) => [
                navigationControlStyle(pressed, colors.navy),
                { opacity: !routeTarget ? 0.45 : pressed ? 0.72 : 1 },
              ]}
            >
              <MaterialCommunityIcons name="google-maps" size={26} color={WHITE} />
            </Pressable>
          </Animated.View>
        </View>
      ) : !showIncomingErrand && !activeJob ? (
        <Animated.View
          style={[
            dashboardStyles.mapControls,
            {
              right: 16,
              bottom: insets.bottom + (workspaceExpanded ? 410 : 134),
            },
          ]}
        >
          <IconButton
            icon="locate"
            label="Center map on my location"
            onPress={() => {
              setCameraFollowing(true);
              void locateMe();
            }}
            busy={locationBusy}
            color={colors.navy}
            backgroundColor={colors.surface}
            borderColor={colors.border}
          />
        </Animated.View>
      ) : null}

      {/* Kept in the tree for the existing location-quality diagnostic state;
          it remains hidden from active navigation chrome. */}
      <View
        style={[
          dashboardStyles.locationIndicator,
          {
            top: insets.top + (activeRouteTarget ? 218 : 72),
            backgroundColor: colors.surface,
            borderColor: colors.border,
            display: "none",
          },
        ]}
      >
        <View
          style={[
            dashboardStyles.locationIndicatorDot,
            {
              backgroundColor: location?.enhanced
                ? colors.success
                : location
                  ? colors.blue
                  : colors.warning,
            },
          ]}
        />
        <View style={dashboardStyles.locationIndicatorCopy}>
          <Text style={[dashboardStyles.locationIndicatorTitle, { color: colors.text }]}>
            {locationQualityLabel}
          </Text>
          <Text style={[dashboardStyles.locationIndicatorSubtitle, { color: colors.textMuted }]}>
            {locationAccuracyLabel}
          </Text>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  controlAnchor: {
    position: "absolute",
  },
  menuBackdrop: {
    flex: 1,
    flexDirection: "row",
    backgroundColor: "rgba(0,0,0,0.45)",
  },
  menuPanel: {
    width: "82%",
    maxWidth: 340,
    height: "100%",
    paddingHorizontal: 20,
    borderRightWidth: 1,
    elevation: 18,
    gap: 18,
  },
  menuHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  menuHeadingCopy: {
    gap: 3,
  },
  menuTitle: {
    fontSize: 20,
    fontWeight: "900",
  },
  menuSubtitle: {
    fontSize: 12,
    fontWeight: "600",
  },
  menuCloseButton: {
    width: 42,
    height: 42,
    borderRadius: 21,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
  },
  menuDivider: {
    height: 1,
  },
  menuItem: {
    minHeight: 52,
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    paddingHorizontal: 12,
    borderRadius: 14,
  },
  menuItemText: {
    flex: 1,
    fontSize: 14,
    fontWeight: "700",
  },
  speedometer: {
    position: "absolute",
    width: 80,
    minHeight: 58,
    borderRadius: 14,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 6,
    elevation: 7,
    shadowColor: "#000000",
    shadowOpacity: 0.28,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
  },
  speedValue: {
    color: WHITE,
    fontSize: 19,
    lineHeight: 22,
    fontWeight: "900",
    fontVariant: ["tabular-nums"],
  },
  speedUnit: {
    color: "#E1E8FF",
    fontSize: 9,
    fontWeight: "900",
    letterSpacing: 0.5,
  },
  reportCount: {
    position: "absolute",
    top: -3,
    right: -3,
    minWidth: 18,
    height: 18,
    paddingHorizontal: 4,
    borderRadius: 9,
    alignItems: "center",
    justifyContent: "center",
  },
  reportCountText: {
    color: WHITE,
    fontSize: 10,
    fontWeight: "900",
  },
});
