import { View } from "react-native";

import { SaMiRunnerDashboardChrome } from "@/components/RunnerDashboardChrome";

import { styles } from "./styles";
import { useRunnerDashboard } from "./useRunnerDashboard";

import { RunnerDashboardMapLayer } from "./components/RunnerDashboardMapLayer";
import { RunnerDashboardWorkspace } from "./components/RunnerDashboardWorkspace";
import { IncomingErrandOverlay } from "./components/IncomingErrandOverlay";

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

  // Keep the map and dashboard chrome visible while account data
  // is being resolved. The workspace appears once loading finishes
  // or a Runner record is available.
  const showWorkspace = Boolean(runner) || !dashboard.loading;

  // Map errors remain non-blocking for the dashboard workspace.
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
      {/* MAP LAYER */}

      <RunnerDashboardMapLayer dashboard={dashboard} />

      {/* EXISTING DASHBOARD WORKSPACE */}

      {showWorkspace ? (
        <RunnerDashboardWorkspace
          dashboard={workspaceDashboard}
        />
      ) : null}

      {/* DASHBOARD CHROME */}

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
          activeErrand={Boolean(activeJob)}
          hasActiveRoute={Boolean(activeRouteTarget)}
          error={error}
          mapError={undefined}
        />
      ) : null}

      {/* INCOMING ERRAND OVERLAY */}

      {authorized ? (
        <IncomingErrandOverlay
          errand={dashboard.incomingErrand}
          bottomInset={insets.bottom}
          busy={dashboard.incomingErrandBusy}
          error={dashboard.incomingErrandError}
          onAccept={() =>
            void dashboard.acceptIncomingErrand()
          }
          onDecline={() =>
            void dashboard.declineIncomingErrand()
          }
        />
      ) : null}
    </View>
  );
}