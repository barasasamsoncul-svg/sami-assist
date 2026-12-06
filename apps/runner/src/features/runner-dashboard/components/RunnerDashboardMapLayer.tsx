
import { Animated, Pressable, StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { SaMiMapboxView } from "../../../../modules/sami-mapbox/src";
import { styles } from "../styles";
import { IconButton } from "./RunnerDashboardPrimitives";
import type { useRunnerDashboard } from "../useRunnerDashboard";
import { RunnerDashboardGoogleMap } from "./RunnerDashboardGoogleMap";
import type { NavigationMode } from "../types";

function normalizeManeuverInstruction(instruction: string) {
  return instruction
    .replace(/\b(?:bear|slight)\s+(right|left)\b/gi, (_match, direction: string) => "Turn " + direction.toLowerCase())
    .trim();
}

function getManeuverIconName(
  type?: string | null,
  modifier?: string | null,
  instruction = "",
) {
  const normalizedType = (type ?? "").trim().toLowerCase();
  const normalizedModifier = (modifier ?? "").trim().toLowerCase();
  const text = instruction.toLowerCase();

  // Roundabouts and rotary exits.
  if (
    normalizedType === "roundabout" ||
    normalizedType === "rotary" ||
    normalizedType === "roundabout turn" ||
    normalizedType === "exit roundabout" ||
    normalizedType === "exit rotary" ||
    /roundabout|rotary/.test(text)
  ) {
    return "refresh";
  }

  // U-turn.
  if (
    normalizedModifier === "uturn" ||
    /u[\s-]?turn|turn around/.test(text)
  ) {
    return "return-down-back";
  }

  // Left-side maneuvers.
if (normalizedModifier === "slight left") {
  return "return-up-back";
}
  if (
    normalizedModifier === "left" ||
    normalizedModifier === "sharp left" ||
    (!normalizedModifier && /\bleft\b/.test(text))
  ) {
    return "return-up-back";
  }

  // Right-side maneuvers.
if (normalizedModifier === "slight right") {
  return "return-up-forward";
}

  if (
    normalizedModifier === "right" ||
    normalizedModifier === "sharp right" ||
    (!normalizedModifier && /\bright\b/.test(text))
  ) {
    return "return-up-forward";
  }

  // Merge and arrival.
  if (normalizedType === "merge") {
    return "git-merge";
  }

  if (normalizedType === "arrive") {
    return "flag";
  }

  return "arrow-up";
}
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

    routeState,


    voiceGuidanceMuted,

    nextManeuverDistance,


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

  // Keep the selected shortest pickup route through acceptance. The native
  // controller removes the incoming pickup marker but retains that same road.
  const mapRoutePreviewMode = incomingPreviewActive
    ? "incoming"
    : activeRouteTarget?.stage === "pickup"
      ? "pickup"
      : "default";

  const maneuverDistanceLabel =
    routeState.status === "active" &&
    nextManeuverDistance &&
    nextManeuverDistance !== "—"
      ? nextManeuverDistance
      : routeState.status === "error"
        ? "Route unavailable"
        : "…";

  const maneuverInstructionLabel =
    routeState.status === "active"
      ? normalizeManeuverInstruction(routeState.nextInstruction?.trim() || routeState.secondaryInstruction?.trim() || " ")
      : routeState.status === "error"
        ? routeState.message || "Route unavailable"
        : "Calculating route…";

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

      {/* Turn instruction: live Mapbox step distance and instruction. */}
      {authorized && activeRouteTarget ? (
        <View
          pointerEvents="none"
          style={[
            styles.maneuverCard,
            {
              top: insets.top + 10,
              backgroundColor: colors.navy,
              borderColor: colors.navy,
            },
          ]}
        >
          <View style={styles.maneuverMainRow}>
            <View style={styles.maneuverIcon}>
              <Ionicons
               name={getManeuverIconName(
               routeState.maneuverType,
               routeState.maneuverModifier,
               maneuverInstructionLabel,
              )}
                size={48}
                color="#FFFFFF"
              />
            </View>

            <View style={styles.maneuverCopy}>
              <Text
                style={styles.maneuverDistance}
                numberOfLines={1}
              >
                {maneuverDistanceLabel}
              </Text>
              <Text
                style={styles.maneuverInstruction}
                numberOfLines={2}
              >
                {maneuverInstructionLabel}
              </Text>
            </View>
          </View>
        </View>
      ) : null}
      {/* Compass / recenter control sits above the active errand sheet. */}
      {!showIncomingErrand &&
navigationCameraState !== "FOLLOWING" &&
navigationCameraState !== "TRANSITION_TO_FOLLOWING" ? (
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
