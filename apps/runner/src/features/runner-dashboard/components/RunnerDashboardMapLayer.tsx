import { Alert, Animated, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { SaMiMapboxView } from "../../../../modules/sami-mapbox/src";
import { styles } from "../styles";
import { IconButton } from "./RunnerDashboardPrimitives";
import type { useRunnerDashboard } from "../useRunnerDashboard";
import { RunnerDashboardGoogleMap } from "./RunnerDashboardGoogleMap";
import type { NavigationMode } from "../types";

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
    routeProfile,
    mapOverviewRequestId,
    setMapOverviewRequestId,
  } = dashboard;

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

  const isNavigationCameraFollowing =
    navigationCameraState === "FOLLOWING" ||
    navigationCameraState === "TRANSITION_TO_FOLLOWING";

  const isNavigationCameraOverview =
    navigationCameraState === "OVERVIEW" ||
    navigationCameraState === "TRANSITION_TO_OVERVIEW";

  // Keep route overview available while the navigation camera is
  // following. Once the runner touches or drags the map, NavigationCamera
  // moves to IDLE/OVERVIEW and the direct recenter control takes priority.
  const showRouteOverviewControl =
    Platform.OS === "android" &&
    mapNavigationActive &&
    isNavigationCameraFollowing;

  const showCameraRecenterControl =
    !showIncomingErrand &&
    (!isNavigationCameraFollowing || isNavigationCameraOverview);

  const mapCameraMode = activeRouteTarget
    ? "navigation"
    : incomingPreviewActive
      ? "free"
      : navigationActive || cameraFollowing
        ? "follow"
        : "free";

  // Keep the selected shortest pickup route through acceptance. The native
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
    <>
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
            showCompass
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

      {/* Google-Maps-style navigation controls stay within their own screen halves. */}
      {mapNavigationActive ? (
        <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>
          <View
            pointerEvents="none"
            style={{
              position: "absolute",
              left: 12,
              top: insets.top + 220,
              width: 66,
              minHeight: 56,
              borderRadius: 14,
              borderWidth: 1,
              borderColor: colors.border,
              backgroundColor: colors.surface,
              alignItems: "center",
              justifyContent: "center",
              paddingVertical: 7,
              elevation: 7,
            }}
          >
            <Text
              style={{
                color: colors.text,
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
                color: colors.textMuted,
                fontSize: 9,
                fontWeight: "900",
                letterSpacing: 0.5,
              }}
            >
              km/h
            </Text>
          </View>

          <View
            style={{
              position: "absolute",
              right: 12,
              top: insets.top + 220,
              width: 52,
              maxWidth: "18%",
              alignItems: "center",
              gap: 9,
            }}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={
                northUp
                  ? "Switch to heading-up compass mode"
                  : "Switch to north-up compass mode"
              }
              accessibilityState={{ selected: northUp }}
              onPress={() => setNorthUp((current) => !current)}
              style={({ pressed }) => ({
                width: 48,
                height: 48,
                borderRadius: 24,
                borderWidth: 1,
                borderColor: colors.border,
                backgroundColor: colors.surface,
                alignItems: "center",
                justifyContent: "center",
                opacity: pressed ? 0.72 : 1,
                elevation: 7,
              })}
            >
              <Ionicons
                name={northUp ? "compass" : "navigate"}
                size={24}
                color={colors.navy}
              />
              {northUp ? (
                <Text
                  style={{
                    position: "absolute",
                    top: 3,
                    color: colors.red,
                    fontSize: 8,
                    fontWeight: "900",
                  }}
                >
                  N
                </Text>
              ) : null}
            </Pressable>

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
                borderColor: colors.border,
                backgroundColor: colors.surface,
                alignItems: "center",
                justifyContent: "center",
                opacity: pressed ? 0.72 : 1,
                elevation: 7,
              })}
            >
              <Ionicons
                name={voiceGuidanceMuted ? "volume-mute" : "volume-high"}
                size={23}
                color={colors.navy}
              />
            </Pressable>

            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Road reports. ${nearbyNavigationReports.length} nearby reports. Tap to view reports or submit one.`}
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
                      .join("\n")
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
                                    error instanceof Error
                                      ? error.message
                                      : "Try again.",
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
                                    error instanceof Error
                                      ? error.message
                                      : "Try again.",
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
                                    error instanceof Error
                                      ? error.message
                                      : "Try again.",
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
                                    error instanceof Error
                                      ? error.message
                                      : "Try again.",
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
                borderColor: colors.border,
                backgroundColor: colors.surface,
                alignItems: "center",
                justifyContent: "center",
                opacity: pressed ? 0.72 : 1,
                elevation: 7,
              })}
            >
              <Ionicons
                name="alert-circle-outline"
                size={22}
                color={colors.navy}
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
          </View>
        </View>
      ) : null}

      {/* Navigation overview and recenter controls. */}
      {showRouteOverviewControl || showCameraRecenterControl ? (
        <Animated.View
          style={[
            styles.mapControls,
            {
              right: 16,
              bottom:
                errandPanelHeight ??
                insets.bottom + (workspaceExpanded ? 410 : 134),
              marginBottom: errandPanelHeight ? 12 : 0,
              display:
                workspaceExpanded && !errandPanelHeight
                  ? "none"
                  : "flex",
            },
          ]}
        >
          {showRouteOverviewControl ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Show route overview"
              onPress={() => {
                setMapOverviewRequestId((current) => current + 1);
              }}
              style={({ pressed }) => [
                styles.mapControlsCompass,
                {
                  backgroundColor: colors.surface,
                  borderColor: colors.border,
                  opacity: pressed ? 0.75 : 1,
                },
              ]}
            >
              <Ionicons
                name="map-outline"
                size={25}
                color={colors.navy}
              />
            </Pressable>
          ) : activeJob ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Recenter navigation"
              onPress={() => {
                setCameraFollowing(true);
                setMapRecenterRequestId((current) => current + 1);
              }}
              style={({ pressed }) => [
                styles.mapControlsCompass,
                {
                  backgroundColor: colors.surface,
                  borderColor: colors.border,
                  opacity: pressed ? 0.75 : 1,
                },
              ]}
            >
              <Ionicons
                name="compass-outline"
                size={25}
                color={colors.navy}
              />
            </Pressable>
          ) : (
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
          )}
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
    </>
  );
}