import { View } from "react-native";

import { SaMiRunnerDashboardChrome } from "@/components/RunnerDashboardChrome";

import { styles } from "./styles";
import { useRunnerDashboard } from "./useRunnerDashboard";

import { RunnerDashboardMapLayer } from "./components/RunnerDashboardMapLayer";
import { RunnerDashboardWorkspace } from "./components/RunnerDashboardWorkspace";
import { RunnerErrandExperience } from "./components/RunnerErrandExperience";
import { IncomingErrandScreen } from "./components/IncomingErrandScreen";

export default function RunnerDashboardView() {
  const dashboard = useRunnerDashboard();

  // Incoming errand:
  // show only the full-page Google map preview and offer details.
  // Do not render dashboard overlays or workspace.
  if (
    dashboard.showIncomingErrand &&
    dashboard.incomingErrand
  ) {
    return (
      <IncomingErrandScreen
        dashboard={dashboard}
      />
    );
  }

  // Existing active errand experience remains unchanged.
  if (dashboard.activeJob) {
    return (
      <RunnerErrandExperience
        dashboard={dashboard}
      />
    );
  }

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
    activeRouteTarget,
    error,
  } = dashboard;

  const showWorkspace =
    Boolean(runner) || !dashboard.loading;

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
      />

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
          onToggleAvailability={() =>
            void toggleAvailability()
          }
          onOpenSection={dashboard.openDashboardSection}
          offersCount={jobs.offers.length}
          activeErrand={false}
          hasActiveRoute={Boolean(activeRouteTarget)}
          error={error}
          mapError={undefined}
        />
      ) : null}
    </View>
  );
}