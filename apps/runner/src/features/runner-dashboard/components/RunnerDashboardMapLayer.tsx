
import { Animated, Pressable, StyleSheet, Text, View } from "react-native";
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
    routePanelStatusText,
    routeState,
    routeInstruction,
    routeSecondaryInstruction,
    voiceGuidanceMuted,
    setVoiceGuidanceMuted,
    nextManeuverDistance,
    routeRemainingDistance,
    routeRemainingTime,
    location,
    locationQualityLabel,
    locationAccuracyLabel,
    workspaceExpanded,
    locationBusy,
    setCameraFollowing,
    locateMe,
    mapScreenActive,
    mapStyleURL,
    navigationActive,
    cameraFollowing,
    mapCameraRef,
    rememberMapCamera,
    mapRecenterRequestId,
    displayCoordinates,
    isOnline,
    setMapReady,
    setMapError,
    setNavigationMode,
    setRouteState,
    setVoiceInstruction,
    routeProfile,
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

  const mapCameraMode = activeRouteTarget
    ? "navigation"
    : incomingPreviewActive
      ? "free"
      : navigationActive || cameraFollowing
        ? "follow"
        : "free";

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
          routePreviewMode={incomingPreviewActive ? "incoming" : "default"}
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

      {/* TURN-BY-TURN MANEUVER CARD
          Only show this after an errand has been accepted.
          The incoming pickup preview does not show active guidance. */}
      {authorized && activeRouteTarget ? (
        <View
          style={[
            styles.maneuverCard,
            {
              top: insets.top + 77,
              backgroundColor: colors.surface,
              borderColor: colors.border,
            },
          ]}
        >
          <View style={styles.maneuverMainRow}>
            <View
              style={[
                styles.maneuverIcon,
                { backgroundColor: colors.blueSoft },
              ]}
            >
              <Ionicons
                name="navigate"
                size={25}
                color={colors.blue}
              />
            </View>

            <View style={styles.maneuverCopy}>
              <Text
                style={[
                  styles.maneuverEyebrow,
                  { color: colors.textMuted },
                ]}
              >
                {routePanelStatusText}
              </Text>

              <Text
                style={[
                  styles.maneuverInstruction,
                  { color: colors.text },
                ]}
                numberOfLines={2}
              >
                {routeState.status === "active"
                  ? routeInstruction
                  : routeState.status === "error"
                    ? routeState.message ||
                      "Route could not be calculated"
                    : routeState.status === "requesting"
                      ? "Finding the best route..."
                      : "Waiting for your GPS position..."}
              </Text>

              {routeState.status === "active" &&
              routeSecondaryInstruction ? (
                <Text
                  style={[
                    styles.maneuverSecondary,
                    { color: colors.textMuted },
                  ]}
                  numberOfLines={1}
                >
                  {routeSecondaryInstruction}
                </Text>
              ) : null}
            </View>

            <Pressable
              accessibilityRole="switch"
              accessibilityState={{
                checked: !voiceGuidanceMuted,
              }}
              accessibilityLabel={
                voiceGuidanceMuted
                  ? "Unmute voice navigation"
                  : "Mute voice navigation"
              }
              onPress={() => {
                setVoiceGuidanceMuted((current) => !current);
              }}
              style={({ pressed }) => [
                styles.voiceToggle,
                {
                  backgroundColor: voiceGuidanceMuted
                    ? colors.paper
                    : colors.blueSoft,
                  borderColor: colors.border,
                  opacity: pressed ? 0.7 : 1,
                },
              ]}
            >
              <Ionicons
                name={
                  voiceGuidanceMuted
                    ? "volume-mute-outline"
                    : "volume-high-outline"
                }
                size={21}
                color={
                  voiceGuidanceMuted
                    ? colors.textMuted
                    : colors.blue
                }
              />
            </Pressable>
          </View>

          {routeState.status === "active" ? (
            <View
              style={[
                styles.maneuverMetrics,
                { borderTopColor: colors.border },
              ]}
            >
              <View style={styles.maneuverMetric}>
                <Text
                  style={[
                    styles.maneuverMetricLabel,
                    { color: colors.textMuted },
                  ]}
                >
                  NEXT TURN
                </Text>

                <Text
                  style={[
                    styles.maneuverMetricValue,
                    { color: colors.text },
                  ]}
                >
                  {nextManeuverDistance
                    ? `In ${nextManeuverDistance}`
                    : "Following route"}
                </Text>
              </View>

              <View style={styles.maneuverMetric}>
                <Text
                  style={[
                    styles.maneuverMetricLabel,
                    { color: colors.textMuted },
                  ]}
                >
                  REMAINING
                </Text>

                <Text
                  style={[
                    styles.maneuverMetricValue,
                    { color: colors.text },
                  ]}
                >
                  {routeRemainingDistance ?? "Calculating"}
                </Text>
              </View>

              <View style={styles.maneuverMetric}>
                <Text
                  style={[
                    styles.maneuverMetricLabel,
                    { color: colors.textMuted },
                  ]}
                >
                  ETA
                </Text>

                <Text
                  style={[
                    styles.maneuverMetricValue,
                    { color: colors.text },
                  ]}
                >
                  {routeRemainingTime ?? "Calculating"}
                </Text>
              </View>
            </View>
          ) : null}

          {voiceGuidanceMuted ? (
            <Text
              style={[
                styles.mutedGuidanceText,
                { color: colors.textMuted },
              ]}
            >
              Voice guidance is muted. Visual directions remain active.
            </Text>
          ) : null}
        </View>
      ) : null}

      {/* Compass / recenter control sits above the active errand sheet. */}
      {!showIncomingErrand ? (
        <Animated.View
          style={[
            styles.mapControls,
            {
              right: 16,
              bottom: errandPanelHeight ?? insets.bottom + (
                workspaceExpanded ? 410 : 134
              ),
              marginBottom: errandPanelHeight ? 12 : 0,
              display: workspaceExpanded && !errandPanelHeight ? "none" : "flex",
            },
          ]}
        >
          {activeJob ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Recenter navigation compass"
              onPress={() => {
                setCameraFollowing(true);
                void locateMe();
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
