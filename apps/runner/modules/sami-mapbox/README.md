
# SaMi Mapbox Native Module

## Purpose

SaMi Mapbox is the native mapping and navigation module used by SaMi Runner for incoming errand previews and active route navigation.

Android is the first implementation and verification target. iOS must reach feature parity in a later roadmap stage.

## Native ownership

- `SaMiMapboxView` is the Expo native host.
- Android inserts one native Mapbox `MapView` directly into the ExpoView.
- The ExpoView uses `shouldUseAndroidLayout` so Android measures and lays out the native child.
- `MapInitOptions` uses Mapbox's default plugin list except for the ScaleBar plugin.
- The compass, logo, attribution and Mapbox lifecycle plugin remain available.
- Android uses `TextureView` rendering for compatibility with the Runner's native view composition and screen transitions.
- The TextureView choice trades some rendering throughput and memory for view-hierarchy compatibility.

## Android MapView lifecycle

Android does not retain the same native MapView instance across a native host detach.

When the host detaches:
1. The current camera state is captured.
2. Pending style retries and map subscriptions are cancelled.
3. The existing MapView and its controllers are disposed.
4. The native MapView is destroyed.

When the host attaches again:
1. A fresh MapView is created.
2. The preserved camera state is restored.
3. Navigation and route observers are attached to the new map lifecycle.
4. The current location and navigation configuration are synchronized.

This lifecycle behaviour must not be confused with retaining the same MapView instance.

## Location ownership

`apps/runner/src/location/runner-location-service.ts` remains SaMi Runner's hardware device-location source.

The location architecture is:

- Expo Location supplies the device GPS fixes to SaMi.
- SaMi shares those fixes with its subscribers and backend.
- The Android native module injects SaMi fixes through `SaMiMapboxNavigationLocationProvider`.
- When following or active navigation requires enhanced location matching, the renderer starts the Mapbox Navigation SDK trip session.
- The Navigation SDK consumes the injected SaMi location provider and returns enhanced road-matched locations.
- The enhanced locations are supplied to the navigation camera, location puck and route-guidance pipeline.

Do not introduce a second independent hardware GPS source for Mapbox navigation.

Keep GPS course and device compass heading as separate values. Map matching, position filtering, stationary detection and bearing stability are part of the navigation roadmap.

## Camera ownership and behaviour

Android uses one `SaMiNavigationCameraController` per MapView lifecycle.

The controller owns:
- `MapboxNavigationViewportDataSource`
- Mapbox `NavigationCamera`
- Camera following and transition requests
- Following and overview viewport configuration
- Enhanced-location updates
- Route and route-progress framing

Camera ownership:

- `cameraMode = free`: the route-preview controller owns route-preview camera fitting.
- `cameraMode = follow`: NavigationCamera owns dashboard location following.
- `cameraMode = navigation`: NavigationCamera owns active route following.

The expected navigation behaviour is:

1. Active navigation uses a tilted, heading-up following camera.
2. Manual gestures interrupt automatic following and yield camera control.
3. Route overview frames the remaining route.
4. Recenter returns to tilted navigation following.

The Android NavigationCamera currently uses `NAVIGATION_PITCH_DEGREES = 50.0` as its initial active-navigation pitch and `FREE_DRIVE_PITCH_DEGREES = 0.0` for free-drive.

The 50-degree value is a calibration starting point, not a claim of exact Google Maps equivalence. Do not set active-navigation pitch to zero or disable programmatic pitch updates to force a permanently flat camera.

The map style disables 3D objects independently of camera pitch. A tilted navigation camera with a clean 2D-style basemap is intentional.

## Camera request bridge

The dashboard communicates explicit camera requests through native view properties:

- `recenterRequestId`: requests a return to following.
- `overviewRequestId`: requests the remaining-route overview.

The request IDs travel through the TypeScript view, Expo native module, native view configuration and renderer to the NavigationCamera controller.

Overview requests wait for the required location and active route. They must not alter the selected route, destination or navigation session.

Manual map interaction must not be fought by continuous automatic camera updates.

## Map presentation and route guidance

The Android renderer uses the Mapbox Standard style and applies the selected day/night preset in code.

The current presentation configuration disables 3D objects while preserving important road, place, transit and point-of-interest labels.

The route and guidance implementation includes:
- Navigation SDK route requests and route alternatives.
- Route progress and travelled-route rendering.
- Traffic-aware route styling.
- Route preview and pickup route-selection policies.
- Off-route detection and recovery.
- Upcoming maneuver arrows.
- Native maneuver guidance and road-shield rendering.
- Voice guidance and mute handling.

The travelled-route line must have one authoritative location source during active navigation: the enhanced matched location. Raw GPS remains available for initial positioning, route requests and fallback purposes.

## Dashboard map surfaces

The Runner dashboard keeps Google Maps for the regular waiting/online dashboard surface.

SaMi Mapbox is used for incoming errand route previews and active route navigation.

Incoming preview and accepted pickup navigation must preserve the selected shortest pickup route through acceptance.

The native module must not take over the regular dashboard map unnecessarily.

## Lifecycle and reliability work still required

The following remain explicit reliability tasks:
- Complete Android `screenActive` camera/rendering behaviour.
- Validate MapView recreation and state restoration.
- Verify navigation observer registration and disposal.
- Profile TextureView rendering and frame performance.
- Confirm camera padding adapts correctly to navigation UI and errand-panel dimensions.
- Add diagnostics and targeted tests for camera state, location freshness and route progress.
- Complete iOS location, camera, route and guidance parity.

The `screenActive` prop exists in the native configuration; its Android camera and rendering gating is not yet considered complete.

## Navigation roadmap

The roadmap is completed sequentially:

- Stage 0: architecture and requirements lock.
- Stage 1: camera behaviour, overview and recenter.
- Stage 2: location estimation and sensor handling.
- Stage 3: route authority and continuity.
- Stage 4: maneuver guidance and route presentation.
- Stage 5: map interaction and dashboard integration.
- Stage 6: Android lifecycle, reliability and performance.
- Stage 7: iOS feature parity.
- Stage 8: full physical-device validation and release sign-off.

Offline maps/routing, speed-limit presentation and additional incident/closure overlays remain deferred until core navigation is stable.

## Verification policy

For Stages 1 through 7, verification consists of:
- Source-code and integration audits.
- TypeScript type-checking.
- Android native compilation.
- Targeted automated tests where applicable.
- Pushed-commit and documentation verification.

Physical-device and emulator acceptance testing is deferred until Stage 8.

A successful build proves compilation, not correct runtime camera behaviour.

Changes to native Kotlin code require a new native Android binary before physical-device testing. OTA updates cannot install new native code.

## Stage completion and GitHub checkpoints

At the end of every stage:

1. The developer completes the local implementation.
2. TypeScript, native compilation and relevant tests are run.
3. The completed work is pushed to the `main` branch.
4. The pushed commit becomes the review baseline.
5. SaMi navigation implementation and documentation are audited against that stage's acceptance criteria.
6. Remaining issues are corrected before the next stage begins.

Do not mark a stage complete merely because its code compiles. Keep compile verification separate from runtime and device acceptance.
