import { Animated, View } from "react-native";
import { useEffect, useRef } from "react";

import { SaMiRunnerDashboardChrome } from "@/components/RunnerDashboardChrome";

import { styles } from "./styles";
import { useRunnerDashboard } from "./useRunnerDashboard";

import { RunnerDashboardMapLayer } from "./components/RunnerDashboardMapLayer";
import { RunnerDashboardWorkspace } from "./components/RunnerDashboardWorkspace";
import { RunnerErrandExperience } from "./components/RunnerErrandExperience";
import { IncomingErrandScreen } from "./components/IncomingErrandScreen";

export default function RunnerDashboardView() {
  const dashboard = useRunnerDashboard();
  const {
    colors,
    insets,
    authorized,
    isOnline,
    onlineLabel,
    canChangeAvailability,
    availabilityBusy,
    currentLocationName,
    runner,
    locationQualityLabel,
    workspaceExpanded,
    setWorkspaceExpanded,
    toggleAvailability,
    jobs,
    activeJob,
    activeRouteTarget,
    error,
  } = dashboard;

  // Keep the same Mapbox native view mounted while the incoming card changes
  // into the accepted errand sheet. Both share this sheet-height animation.
  const errandPanelHeight = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    errandPanelHeight.setValue(0);
  }, [activeJob?.id, errandPanelHeight]);

  const hasIncomingErrand = Boolean(
    dashboard.showIncomingErrand && dashboard.incomingErrand,
  );
  const showWorkspace = Boolean(runner) || !dashboard.loading;
  const workspaceDashboard = {
    ...dashboard,
    mapError: "",
  };

  return (
    <View
      style={[
        styles.root,
        { backgroundColor: colors.paper },
      ]}
    >
      <RunnerDashboardMapLayer
        dashboard={dashboard}
        errandPanelHeight={activeJob ? errandPanelHeight : undefined}
      />

      {hasIncomingErrand ? (
        <IncomingErrandScreen dashboard={dashboard} />
      ) : activeJob ? (
        <RunnerErrandExperience
          dashboard={dashboard}
          panelHeight={errandPanelHeight}
        />
      ) : (
        <>
          {showWorkspace ? (
            <RunnerDashboardWorkspace
              dashboard={workspaceDashboard}
            />
          ) : null}

          {authorized ? (
            <SaMiRunnerDashboardChrome
              topInset={insets.top}
              bottomInset={insets.bottom}
              isOnline={isOnline}
              statusLabel={onlineLabel}
              authorized={Boolean(authorized)}
              canChangeAvailability={canChangeAvailability}
              availabilityBusy={availabilityBusy}
              locationLabel={
                currentLocationName ||
                runner?.serviceArea ||
                locationQualityLabel
              }
              expanded={workspaceExpanded}
              onExpandedChange={setWorkspaceExpanded}
              onToggleAvailability={() => void toggleAvailability()}
              onOpenSection={dashboard.openDashboardSection}
              offersCount={jobs.offers.length}
              activeErrand={false}
              hasActiveRoute={Boolean(activeRouteTarget)}
              error={error}
              mapError={undefined}
            />
          ) : null}
        </>
      )}
    </View>
  );
}
