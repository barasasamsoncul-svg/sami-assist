
# SaMi Runner

## Runner Dashboard modules

The Expo Router dashboard route is intentionally kept small at `app/(app)/index.tsx`.

The screen is composed from the feature modules under `src/features/runner-dashboard/`:

| File | Responsibility |
| --- | --- |
| `useRunnerDashboard.ts` | Session, runner profile, errand loading/polling, availability, location tracking, navigation state and user actions |
| `RunnerDashboardView.tsx` | Root screen composition and SaMi dashboard chrome |
| `components/RunnerDashboardMapLayer.tsx` | Native SaMi Maps view, Google Maps fallback and map overlays |
| `components/RunnerDashboardWorkspace.tsx` | Runner workspace, account states, offers, active errand actions and availability UI |
| `components/RunnerDashboardPrimitives.tsx` | Reusable buttons, section headings and route points |
| `styles.ts` | Screen styles |
| `types.ts`, `utils.ts` | Shared model types and formatting/status helpers |

## Dashboard map architecture

The Runner dashboard uses two map surfaces:

- Google Maps for the regular waiting/online dashboard surface.
- SaMi Mapbox for incoming errand previews and active route navigation.

The map selection and overlays are managed by `components/RunnerDashboardMapLayer.tsx`.

Do not replace the existing map-surface separation without an explicit architectural reason.

## Navigation implementation

The native Mapbox implementation is documented in [`modules/sami-mapbox/README.md`](modules/sami-mapbox/README.md).

The Android navigation camera uses Mapbox NavigationCamera and MapboxNavigationViewportDataSource.

Its expected behaviour includes:
- Tilted, heading-up active navigation.
- Manual gesture control without camera fighting.
- Remaining-route overview.
- Recenter to tilted following.
- Enhanced road-matched location during navigation.

A clean 2D-style basemap with 3D objects disabled does not mean the active navigation camera must be flat.

## Location ownership

`src/location/runner-location-service.ts` remains the SaMi Runner hardware GPS source.

The SaMi location pipeline supplies location fixes to the map and backend. The Mapbox Navigation SDK consumes the injected SaMi provider for enhanced road matching during following/navigation.

Do not introduce another independent hardware GPS source for the Mapbox navigation experience.

## Navigation roadmap

The work is completed one stage at a time:

0. Architecture and requirements lock.
1. Camera behaviour, route overview and recenter.
2. Location estimation and sensor handling.
3. Route authority and continuity.
4. Maneuver guidance and route presentation.
5. Map interaction and dashboard integration.
6. Android lifecycle, reliability and performance.
7. iOS feature parity.
8. Full physical-device validation and release sign-off.

Do not skip stages or mark a stage complete merely because the code compiles.

## Local verification

Run the TypeScript check from this directory:

```powershell
npm run typecheck
```

For Android native Mapbox changes, run from the `android` directory:

```powershell
.\gradlew.bat :sami-mapbox:compileReleaseKotlin
```

Stages 1 through 7 use source audits, TypeScript checks, native compilation and applicable automated tests.

Physical-device and emulator testing is deferred until Stage 8. Native Kotlin changes require a newly built Android binary before device testing; OTA updates cannot install native code.

## Git workflow and stage checkpoints

SaMi development uses the `main` branch. The former `feat/sami-native-app` branch is deleted.

At the end of every completed stage:

1. Run the relevant local verification.
2. Push the completed work to `main`.
3. Share the pushed commit for review.
4. Audit the actual pushed files and relevant documentation.
5. Record the stage result and remaining issues.
6. Begin the next stage only after the current stage passes its code-level acceptance criteria.

Do not push unfinished work or claim runtime/device acceptance based only on compilation.
