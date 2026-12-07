import React, { memo } from "react";
import { requireNativeView } from "expo";

import type { SaMiMapboxViewProps } from "./SaMiMapbox.types";

const NativeSaMiMapboxView =
  requireNativeView<SaMiMapboxViewProps>("SaMiMapbox");

function SaMiMapboxView(props: SaMiMapboxViewProps) {
  const accessToken = props.accessToken?.trim() ?? "";

  return (
    <NativeSaMiMapboxView
      {...props}
      accessToken={accessToken}
mapStyleURL={
  props.mapStyleURL ?? "mapbox://styles/mapbox/standard"
}
mapStylePreset={props.mapStylePreset ?? "day"}
      initialLatitude={props.initialLatitude ?? -1.2921}
      initialLongitude={props.initialLongitude ?? 36.8219}
      initialZoom={props.initialZoom ?? 14.5}
      initialBearing={props.initialBearing ?? 0}
      renderSurface="texture"
      showUserLocation={props.showUserLocation ?? false}
      hasUserLocation={
        Boolean(
          props.hasUserLocation &&
          typeof props.userLatitude === "number" &&
          Number.isFinite(props.userLatitude) &&
          typeof props.userLongitude === "number" &&
          Number.isFinite(props.userLongitude)
        )
      }
      userLatitude={props.userLatitude ?? props.initialLatitude ?? -1.2921}
      userLongitude={props.userLongitude ?? props.initialLongitude ?? 36.8219}
      userBearing={props.userBearing ?? 0}
      hasUserBearing={props.hasUserBearing ?? false}
      locationPulsingEnabled={props.locationPulsingEnabled ?? false}
      cameraMode={props.cameraMode ?? "free"}
      recenterRequestId={props.recenterRequestId ?? 0}
      overviewRequestId={props.overviewRequestId ?? 0}
    />
  );
}

export default memo(SaMiMapboxView);
