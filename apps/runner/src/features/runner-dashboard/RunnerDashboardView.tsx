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
const initialCollapsedPanelHeight =
  74 + Math.max(insets.bottom, 12);

const errandPanelHeight = useRef(
  new Animated.Value(
    activeJob ? initialCollapsedPanelHeight : 0,
  ),
).current;

useEffect(() => {
  errandPanelHeight.setValue(
    activeJob ? initialCollapsedPanelHeight : 0,
  );
}, [
  activeJob?.id,
  initialCollapsedPanelHeight,
  errandPanelHeight,
]);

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
              ratingAverage={runner?.ratingAverage ?? 5}
              ratingCount={runner?.ratingCount ?? 0}
              acceptanceRate={runner?.acceptanceScore ?? runner?.acceptanceRate ?? 100}
              performanceTierPurpose={runner?.performanceTierPurpose ?? ""}
              performanceTierBenefits={runner?.performanceTierBenefits ?? []}
              cancellationRate={runner?.cancellationRate ?? null}
              performanceTier={runner?.performanceTier ?? null}
              performanceTierPointsRequired={runner?.performanceTierPointsRequired ?? null}
              performancePoints={runner?.performancePoints ?? null}
              nextPerformanceTier={runner?.nextPerformanceTier ?? null}
              nextPerformanceTierPoints={runner?.nextPerformanceTierPoints ?? null}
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
