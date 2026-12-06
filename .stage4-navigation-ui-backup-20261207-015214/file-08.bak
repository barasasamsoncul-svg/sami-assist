
import { Animated, Platform, Pressable, StyleSheet, Text, View } from "react-native";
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

  const showRouteOverviewControl =
    Platform.OS === "android" &&
    mapNavigationActive &&
    !isNavigationCameraOverview;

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
