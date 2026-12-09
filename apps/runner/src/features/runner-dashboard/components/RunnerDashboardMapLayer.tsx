import { Alert, Animated, Linking, Modal, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { useCallback, useEffect, useState } from "react";
import { Ionicons, MaterialCommunityIcons } from "@expo/vector-icons";
import { SaMiMapboxView } from "../../../../modules/sami-mapbox/src";
import { styles } from "../styles";
import { IconButton } from "./RunnerDashboardPrimitives";
import type { useRunnerDashboard } from "../useRunnerDashboard";
import { RunnerDashboardGoogleMap } from "./RunnerDashboardGoogleMap";
import type { NavigationMode } from "../types";
import type { RunnerDashboardSection } from "@/components/RunnerDashboardChrome";

type Props = {
  dashboard: ReturnType<typeof useRunnerDashboard>;
  errandPanelHeight?: Animated.Value;
};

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

  /*
   * An accepted errand takes priority over an incoming preview.
   * Incoming assignments only preview the pickup destination.
   */
  const incomingPreviewActive = Boolean(
    showIncomingErrand &&
      incomingRouteTarget &&
      !activeJobIsTrackable,
  );

  const mapboxShouldRender = Boolean(
    activeJob || activeJobIsTrackable || showIncomingErrand,
  );

  const routeTarget = activeRouteTarget ?? (
    incomingPreviewActive ? incomingRouteTarget : null
  );

  /*
   * Incoming previews use the existing Mapbox route renderer, but do not
   * start a Navigation SDK trip session. The trip session is activated
   * after the Runner accepts and the active route becomes available.
   */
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

  // Keep the current route preference through acceptance. The native
  // controller removes the incoming pickup marker but retains that same road.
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
              hasCompassHeading
                ? (location?.compassHeading ?? undefined)
                : undefined
            }
            hasUserCompassHeading={hasCompassHeading}
            userCompassCalibration={
              location?.compassCalibration ?? undefined
            }
            userCompassTimestamp={
              location?.compassTimestamp ?? undefined
            }
            recenterRequestId={mapRecenterRequestId}
            overviewRequestId={mapOverviewRequestId}
            northUp={northUp}
            showCompass={false}
            showScaleBar={false}
            screenActive={mapScreenActive}
            navigationActive={mapNavigationActive}
            cameraMode={mapCameraMode}
            puckBearing="course"
            locationPulsingEnabled={Boolean(isOnline && authorized)}
            hasRouteDestination={Boolean(
              authorized && routeTarget,
            )}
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
              // A transient map or tile failure must not interrupt
              // the Runner's dashboard or incoming errand flow.
              setMapError(event.nativeEvent.message);
            }}
            onNavigationStatusChanged={(event) => {
              setNavigationMode(
                event.nativeEvent.mode as NavigationMode,
              );

              const cameraState = event.nativeEvent.cameraState;

              if (cameraState) {
                setNavigationCameraState(cameraState);
              }

              if (typeof event.nativeEvent.northUp === "boolean") {
                setNorthUp(event.nativeEvent.northUp);
              }
            }}
            onRouteChanged={(event) => {
              setRouteState(event.nativeEvent);
            }}
            onVoiceInstructionChanged={(event) => {
              setVoiceInstruction(event.nativeEvent);
            }}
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
          onCameraFollowInterrupted={() => {
            setCameraFollowing(false);
          }}
          onMapReady={() => {
            setMapReady(true);
            setMapError("");
          }}
        />
      )}

      {/* Google Maps-style navigation controls. All controls use the
          same animated errand-panel offset so their positions stay aligned. */}
      {mapNavigationActive ? (
        <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>
          {/* Customer call and Runner menu stay on the lower edge of the animated sheet. */}
          <Animated.View
            style={{
              position: "absolute",
              left: 12,
              bottom: panelBottom(-68),
              zIndex: 32,
              elevation: 18,
            }}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Call customer"
              onPress={() => {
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
              }}
              style={({ pressed }) => ({
                width: 48,
                height: 48,
                borderRadius: 24,
                borderWidth: 1,
                borderColor: "#25336B",
                backgroundColor: "#000535",
                alignItems: "center",
                justifyContent: "center",
                opacity: pressed ? 0.72 : 1,
                elevation: 8,
                shadowColor: "#000000",
                shadowOpacity: 0.28,
                shadowRadius: 8,
                shadowOffset: { width: 0, height: 2 },
              })}
            >
              <Ionicons name="call-outline" size={22} color="#FFFFFF" />
            </Pressable>
          </Animated.View>

          <Animated.View
            style={{
              position: "absolute",
              right: 12,
              bottom: panelBottom(-68),
              zIndex: 32,
              elevation: 18,
            }}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Open Runner menu"
              onPress={() => setNavigationMenuOpen(true)}
              style={({ pressed }) => ({
                width: 48,
                height: 48,
                borderRadius: 24,
                borderWidth: 1,
                borderColor: "#25336B",
                backgroundColor: "#000535",
                alignItems: "center",
                justifyContent: "center",
                opacity: pressed ? 0.72 : 1,
                elevation: 8,
                shadowColor: "#000000",
                shadowOpacity: 0.28,
                shadowRadius: 8,
                shadowOffset: { width: 0, height: 2 },
              })}
            >
              <Ionicons name="menu" size={24} color="#FFFFFF" />
            </Pressable>
          </Animated.View>

          <Modal
            visible={navigationMenuOpen}
            transparent
            animationType="fade"
            statusBarTranslucent
            onRequestClose={() => setNavigationMenuOpen(false)}
          >
            <View
              style={{
                flex: 1,
                flexDirection: "row",
                backgroundColor: "rgba(0,0,0,0.45)",
              }}
            >
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Close Runner menu"
                onPress={() => setNavigationMenuOpen(false)}
                style={StyleSheet.absoluteFill}
              />
              <View
                style={{
                  width: "82%",
                  maxWidth: 340,
                  height: "100%",
                  paddingTop: insets.top + 22,
                  paddingBottom: Math.max(insets.bottom, 18),
                  paddingHorizontal: 20,
                  backgroundColor: colors.surface,
                  borderRightWidth: 1,
                  borderColor: colors.border,
                  elevation: 18,
                  gap: 18,
                }}
              >
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                  }}
                >
                  <View style={{ gap: 3 }}>
                    <Text style={{ color: colors.text, fontSize: 20, fontWeight: "900" }}>
                      SaMi Runner
                    </Text>
                    <Text style={{ color: colors.textMuted, fontSize: 12, fontWeight: "600" }}>
                      Runner menu
                    </Text>
                  </View>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Close Runner menu"
                    onPress={() => setNavigationMenuOpen(false)}
                    hitSlop={10}
                    style={{
                      width: 42,
                      height: 42,
                      borderRadius: 21,
                      alignItems: "center",
                      justifyContent: "center",
                      backgroundColor: colors.paper,
                      borderWidth: 1,
                      borderColor: colors.border,
                    }}
                  >
                    <Ionicons name="close" size={22} color={colors.text} />
                  </Pressable>
                </View>

                <View style={{ height: 1, backgroundColor: colors.border }} />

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
                    style={({ pressed }) => ({
                      minHeight: 52,
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 14,
                      paddingHorizontal: 12,
                      borderRadius: 14,
                      backgroundColor: pressed ? colors.paper : "transparent",
                    })}
                  >
                    <Ionicons name={iconName} size={21} color={colors.textMuted} />
                    <Text style={{ color: colors.text, fontSize: 14, fontWeight: "700" }}>
                      {label}
                    </Text>
                  </Pressable>
                ))}
              </View>
            </View>
          </Modal>

          {/* Left-side speedometer */}
          <Animated.View
            pointerEvents="none"
            style={{
              position: "absolute",
              left: 12,
              bottom: panelBottom(64),
              width: 80,
              minHeight: 52,
              borderRadius: 12,
              borderWidth: 1,
              borderColor: "#25336B",
              backgroundColor: "#000535",
              alignItems: "center",
              justifyContent: "center",
              paddingVertical: 7,
              elevation: 7,
              shadowColor: "#000000",
              shadowOpacity: mode === "dark" ? 0.3 : 0.14,
              shadowRadius: 8,
              shadowOffset: { width: 0, height: 2 },
            }}
          >
            <Text
              style={{
                color: "#FFFFFF",
                fontSize: 19,
                lineHeight: 22,
                fontWeight: "900",
                fontVariant: ["tabular-nums"],
              }}
            >
              {typeof location?.speedMetersPerSecond === "number" &&
              Number.isFinite(location.speedMetersPerSecond)
                ? Math.round(Math.max(0, location.speedMetersPerSecond) * 3.6)
                : 0}
            </Text>
            <Text
              style={{
                color: "#E1E8FF",
                fontSize: 9,
                fontWeight: "900",
                letterSpacing: 0.5,
              }}
            >
              km/h
            </Text>
          </Animated.View>

          {/* 1. Report */}
          <Animated.View
            style={{
              position: "absolute",
              right: 12,
              bottom: panelBottom(64),
            }}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Report a navigation issue. ${nearbyNavigationReports.length} nearby reports.`}
              onPress={() => {
                const summary = nearbyNavigationReports.length
                  ? nearbyNavigationReports
                      .slice(0, 4)
                      .map((report) => {
                        const label = report.category.replace(/_/g, " ");
                        const distance =
                          report.distanceMeters < 1000
                            ? `${Math.round(report.distanceMeters / 10) * 10} m`
                            : `${(report.distanceMeters / 1000).toFixed(1)} km`;
                        return `${label} · ${distance} away`;
                      })
                      .join("\\n")
                  : "No nearby road reports have been received.";

                Alert.alert("Nearby road reports", summary, [
                  {
                    text: "Report an issue",
                    onPress: () =>
                      Alert.alert(
                        "Report a road issue",
                        "Choose what you can see ahead.",
                        [
                          {
                            text: "Accident",
                            onPress: () =>
                              void reportNavigationIssue("accident").catch(
                                (error) =>
                                  Alert.alert(
                                    "Report not sent",
                                    error instanceof Error ? error.message : "Try again.",
                                  ),
                              ),
                          },
                          {
                            text: "Road hazard",
                            onPress: () =>
                              void reportNavigationIssue("road_hazard").catch(
                                (error) =>
                                  Alert.alert(
                                    "Report not sent",
                                    error instanceof Error ? error.message : "Try again.",
                                  ),
                              ),
                          },
                          {
                            text: "Road closure",
                            onPress: () =>
                              void reportNavigationIssue("road_closure").catch(
                                (error) =>
                                  Alert.alert(
                                    "Report not sent",
                                    error instanceof Error ? error.message : "Try again.",
                                  ),
                              ),
                          },
                          {
                            text: "Heavy traffic",
                            onPress: () =>
                              void reportNavigationIssue("heavy_traffic").catch(
                                (error) =>
                                  Alert.alert(
                                    "Report not sent",
                                    error instanceof Error ? error.message : "Try again.",
                                  ),
                              ),
                          },
                          { text: "Cancel", style: "cancel" },
                        ],
                      ),
                  },
                  { text: "Close", style: "cancel" },
                ]);
              }}
              style={({ pressed }) => ({
                width: 48,
                height: 48,
                borderRadius: 24,
                borderWidth: 1,
                borderColor: "#25336B",
                backgroundColor: "#000535",
                alignItems: "center",
                justifyContent: "center",
                opacity: pressed ? 0.72 : 1,
                elevation: 7,
                shadowColor: "#000000",
                shadowOpacity: 0.28,
                shadowRadius: 8,
                shadowOffset: { width: 0, height: 2 },
              })}
            >
              <Ionicons
                name="alert-circle-outline"
                size={22}
                color="#FFFFFF"
              />
              {nearbyNavigationReports.length > 0 ? (
                <View
                  style={{
                    position: "absolute",
                    top: -3,
                    right: -3,
                    minWidth: 18,
                    height: 18,
                    paddingHorizontal: 4,
                    borderRadius: 9,
                    backgroundColor: colors.red,
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  <Text
                    style={{
                      color: "#FFFFFF",
                      fontSize: 10,
                      fontWeight: "900",
                    }}
                  >
                    {Math.min(nearbyNavigationReports.length, 9)}
                  </Text>
                </View>
              ) : null}
            </Pressable>
          </Animated.View>

          {/* Overview: route icon toggles back to live navigation. */}
          <Animated.View
            style={{
              position: "absolute",
              left: 12,
              bottom: panelBottom(8),
              zIndex: 24,
            }}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={isNavigationCameraOverview ? "Return to live navigation" : "Show complete route overview"}
              onPress={() => {
                if (isNavigationCameraOverview) {
                  resumeNavigationFollowing();
                } else {
                  setMapOverviewRequestId((current) => current + 1);
                }
              }}
              style={({ pressed }) => ({
                width: 48,
                height: 48,
                borderRadius: 24,
                borderWidth: 1,
                borderColor: "#25336B",
                backgroundColor: "#000535",
                alignItems: "center",
                justifyContent: "center",
                opacity: pressed ? 0.72 : 1,
                elevation: 7,
                shadowColor: "#000000",
                shadowOpacity: 0.28,
                shadowRadius: 8,
                shadowOffset: { width: 0, height: 2 },
              })}
            >
              {isNavigationCameraOverview ? (
                <Ionicons name="navigate" size={22} color="#FFFFFF" />
              ) : (
                <MaterialCommunityIcons name="routes" size={23} color="#FFFFFF" />
              )}
            </Pressable>
          </Animated.View>

          {/* 3. Sound */}
          <Animated.View
            style={{
              position: "absolute",
              right: 12,
              bottom: panelBottom(120),
            }}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={
                voiceGuidanceMuted
                  ? "Unmute voice navigation"
                  : "Mute voice navigation"
              }
              accessibilityState={{ selected: voiceGuidanceMuted }}
              onPress={() =>
                setVoiceGuidanceMuted((current) => !current)
              }
              style={({ pressed }) => ({
                width: 48,
                height: 48,
                borderRadius: 24,
                borderWidth: 1,
                borderColor: "#25336B",
                backgroundColor: "#000535",
                alignItems: "center",
                justifyContent: "center",
                opacity: pressed ? 0.72 : 1,
                elevation: 7,
                shadowColor: "#000000",
                shadowOpacity: 0.28,
                shadowRadius: 8,
                shadowOffset: { width: 0, height: 2 },
              })}
            >
              <Ionicons
                name={voiceGuidanceMuted ? "volume-mute" : "volume-high"}
                size={23}
                color="#FFFFFF"
              />
            </Pressable>
          </Animated.View>

          {/* Compass: N locks north-up; the arrow restores heading-up. */}
          <Animated.View
            style={{
              position: "absolute",
              right: 12,
              bottom: panelBottom(176),
              zIndex: 24,
            }}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={northUp ? "Switch to heading-up orientation" : "Switch to north-up orientation"}
              accessibilityState={{ selected: northUp }}
              onPress={() => setNorthUp((current) => !current)}
              style={({ pressed }) => ({
                width: 48,
                height: 48,
                borderRadius: 24,
                borderWidth: 1,
                borderColor: "#25336B",
                backgroundColor: "#000535",
                alignItems: "center",
                justifyContent: "center",
                opacity: pressed ? 0.72 : 1,
                elevation: 7,
                shadowColor: "#000000",
                shadowOpacity: 0.28,
                shadowRadius: 8,
                shadowOffset: { width: 0, height: 2 },
              })}
            >
              {northUp ? (
                <Text style={{ color: "#FFFFFF", fontSize: 17, fontWeight: "900" }}>N</Text>
              ) : (
                <Ionicons name="navigate-outline" size={22} color="#FFFFFF" />
              )}
            </Pressable>
          </Animated.View>

          {/* 5. Google Maps — the active stage destination, never a generic map. */}
          <Animated.View
            style={{
              position: "absolute",
              right: 12,
              bottom: panelBottom(232),
            }}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Open active errand destination in Google Maps"
              disabled={!routeTarget}
              onPress={() => {
                if (!routeTarget) {
                  Alert.alert(
                    "Destination unavailable",
                    "There is no active errand destination to open.",
                  );
                  return;
                }

                const destination =
                  `${routeTarget.latitude},${routeTarget.longitude}`;
                const googleMode = routeProfile === "cycling" ? "b" : "d";
                const googleTravelMode =
                  routeProfile === "cycling" ? "bicycling" : "driving";
                const url =
                  Platform.OS === "android"
                    ? `google.navigation:q=${destination}&mode=${googleMode}`
                    : `https://www.google.com/maps/dir/?api=1&destination=${destination}&travelmode=${googleTravelMode}`;
                const fallbackUrl =
                  `https://www.google.com/maps/dir/?api=1&destination=${destination}&travelmode=${googleTravelMode}`;

                void Linking.openURL(url).catch(() =>
                  Linking.openURL(fallbackUrl).catch(() =>
                    Alert.alert(
                      "Google Maps unavailable",
                      "Google Maps could not be opened on this device.",
                    ),
                  ),
                );
              }}
              style={({ pressed }) => ({
                width: 48,
                height: 48,
                borderRadius: 24,
                borderWidth: 1,
                borderColor: "#25336B",
                backgroundColor: "#000535",
                alignItems: "center",
                justifyContent: "center",
                opacity: !routeTarget ? 0.45 : pressed ? 0.72 : 1,
                elevation: 7,
                shadowColor: "#000000",
                shadowOpacity: 0.28,
                shadowRadius: 8,
                shadowOffset: { width: 0, height: 2 },
              })}
            >
              <MaterialCommunityIcons name="google-maps" size={25} color="#FFFFFF" />
            </Pressable>
          </Animated.View>

          {/* Locate Me remains visible in all camera states. */}
          <Animated.View
            style={{
              position: "absolute",
              right: 12,
              bottom: panelBottom(8),
              zIndex: 24,
            }}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Locate me and resume navigation following"
              onPress={resumeNavigationFollowing}
              style={({ pressed }) => ({
                width: 48,
                height: 48,
                borderRadius: 24,
                borderWidth: 1,
                borderColor: "#25336B",
                backgroundColor: "#000535",
                alignItems: "center",
                justifyContent: "center",
                opacity: pressed ? 0.72 : 1,
                elevation: 8,
                shadowColor: "#000000",
                shadowOpacity: 0.28,
                shadowRadius: 8,
                shadowOffset: { width: 0, height: 2 },
              })}
            >
              <Ionicons name="locate" size={24} color="#FFFFFF" />
            </Pressable>
          </Animated.View>
        </View>
      ) : !showIncomingErrand && !activeJob ? (
        <Animated.View
          style={[
            styles.mapControls,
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

      {/* LOCATION QUALITY — intentionally hidden from dashboard chrome */}
      <View
        style={[
          styles.locationIndicator,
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
            styles.locationIndicatorDot,
            {
              backgroundColor: location?.enhanced
                ? colors.success
                : location
                  ? colors.blue
                  : colors.warning,
            },
          ]}
        />

        <View style={styles.locationIndicatorCopy}>
          <Text
            style={[
              styles.locationIndicatorTitle,
              { color: colors.text },
            ]}
          >
            {locationQualityLabel}
          </Text>

          <Text
            style={[
              styles.locationIndicatorSubtitle,
              { color: colors.textMuted },
            ]}
          >
            {locationAccuracyLabel}
          </Text>
        </View>
      </View>
    </View>
  );
}