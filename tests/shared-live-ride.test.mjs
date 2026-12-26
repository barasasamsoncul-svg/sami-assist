import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { sortMigrationFiles } from "../scripts/migration-order.mjs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("Customer can create and inspect share links without invalidating previous recipients", () => {
  const endpoint = read("../app/api/customer/errands/[id]/share-link/route.ts");
  assert.match(endpoint, /getCurrentUser\(request\)/);
  assert.match(endpoint, /user\.role !== "customer"/);
  assert.match(endpoint, /e\.customer_id = \$2::uuid/);
  assert.match(endpoint, /randomBytes\(32\)\.toString\("base64url"\)/);
  assert.match(endpoint, /createHash\("sha256"\)/);
  assert.match(endpoint, /tokenHash/);
  assert.match(endpoint, /s\.expires_at IS NULL OR s\.expires_at > now\(\)/);
  assert.match(endpoint, /VALUES \(\$1::uuid, \$2::uuid, \$3, NULL\)/);
  assert.doesNotMatch(endpoint, /interval '24 hours'/);
  assert.doesNotMatch(endpoint, /export async function DELETE/);
  const postHandler = endpoint.slice(endpoint.indexOf("export async function POST"));
  assert.doesNotMatch(postHandler, /UPDATE public\.errand_live_share_links[\s\S]*SET revoked_at/);
  assert.doesNotMatch(postHandler, /Too many share links/);
});

test("public live-ride endpoint exposes Runner GPS and destination points, never pickup or account details", () => {
  const endpoint = read("../app/api/public/shared-rides/[token]/route.ts");
  assert.match(endpoint, /s\.token_hash = \$1/);
  assert.match(endpoint, /s\.revoked_at IS NULL/);
  assert.match(endpoint, /s\.expires_at IS NULL OR s\.expires_at > now\(\)/);
  assert.match(endpoint, /runner_live_locations/);
  assert.match(endpoint, /runner_job_completion_location_snapshots/);
  assert.match(endpoint, /runnerJob.status === "completed"/);
  assert.match(endpoint, /runner_vehicles/);
  assert.match(endpoint, /runnerTransportType/);
  assert.match(endpoint, /normalizeRunnerTransportType/);
  assert.match(endpoint, /j\.accepted_runner_id = \$2::uuid/);
  assert.match(endpoint, /LOCATION_FRESHNESS_SECONDS = 90/);
  assert.match(endpoint, /destination_latitude/);
  assert.match(endpoint, /route_stops/);
  assert.match(endpoint, /destinations,/);
  assert.match(endpoint, /runnerLocation,/);
  assert.match(endpoint, /j\.status IN \('accepted', 'in_progress'\)/);
  assert.match(endpoint, /share\.status/);
  assert.match(endpoint, /runnerJob.status === "completed"/);
  assert.match(endpoint, /status: 503/);
  assert.doesNotMatch(endpoint, /pickup_latitude|pickup_longitude|pickup_location|customer_id|runner_name|public_code/);
});

test("Customer Share action opens the platform-native share sheet with a newly-created link", () => {
  const screen = read("../apps/mobile/src/components/CustomerLiveTrackingScreen.tsx");
  assert.match(screen, /import[\s\S]*Share,[\s\S]*from "react-native"/);
  assert.match(screen, /\/share-link/);
  assert.match(screen, /Share\.share\(/);
  assert.match(screen, /dialogTitle: "Share live SaMi tracking"/);
  assert.doesNotMatch(screen, /Stop sharing live link/);
  assert.doesNotMatch(screen, /stopSharingLiveRide/);
  assert.doesNotMatch(screen, /method: "DELETE"/);
  assert.doesNotMatch(screen, /device sharing action will be connected/);
});

test("shared ride page detects iOS and Android and links to their app stores", () => {
  const page = read("../apps/website/features/errands/components/SharedRideTrackingPage.tsx");
  assert.match(page, /Android/i);
  assert.match(page, /iPad|iPhone|iPod/);
  assert.match(page, /navigator\.maxTouchPoints/);
  assert.match(page, /play\.google\.com\/store\/apps\/details\?id=com\.sami\.errands/);
  assert.match(page, /NEXT_PUBLIC_SAMI_IOS_APP_STORE_URL/);
  assert.match(page, /apps\.apple\.com\/search/);
  assert.match(page, /setTimeout\(refresh, 5000\)/);
});

test("shared map shows no pickup and can draw multiple destination markers", () => {
  const map = read("../apps/website/features/errands/components/ErrandMap.tsx");
  const page = read("../apps/website/features/errands/components/SharedRideTrackingPage.tsx");
  assert.match(map, /additionalDestinations/);
  assert.match(map, /liveMarkerLabel/);
  assert.match(map, /liveMarkerGlyph/);
  assert.match(map, /showTrackingCoordinates/);
  assert.match(map, /firstLiveFixArrived/);
  assert.match(map, /lastFramedDestinationsRef\.current !== destinationFrameKey/);
  assert.match(page, /pickup=\{null\}/);
  assert.match(page, /additionalDestinations=\{additionalDestinations\}/);
  assert.match(page, /locationVisibilityNote=/);
  assert.match(page, /liveMarkerGlyph=\{runnerMarkerGlyph\}/);
});

test("shared tracking tokens have an explicit expiry and a stored digest only", () => {
  const migration = read("../database/migrations/2026-12-26-customer-shared-live-tracking.sql");
  const endpoint = read("../app/api/customer/errands/[id]/share-link/route.ts");
  assert.match(migration, /token_hash text NOT NULL UNIQUE/);
  assert.match(migration, /expires_at timestamptz,/);
  assert.match(migration, /revoked_at timestamptz/);
  const lifetimeMigration = read("../database/migrations/2026-12-26-customer-shared-live-tracking-lifetime.sql");
  assert.match(lifetimeMigration, /ALTER COLUMN expires_at DROP NOT NULL/);
  assert.match(lifetimeMigration, /SET expires_at = NULL,[\s\S]*revoked_at = NULL/);
  assert.match(lifetimeMigration, /'completion_submitted'/);
  assert.match(endpoint, /tokenHash/);
  assert.doesNotMatch(endpoint, /INSERT INTO public\.errand_live_share_links[\s\S]{0,240}token[,\s]/);
});

test("shared tracking migration dependency is explicitly ordered by the production sorter", () => {
  const baseName = "2026-12-26-customer-shared-live-tracking.sql";
  const lifetimeName = "2026-12-26-customer-shared-live-tracking-lifetime.sql";
  const ordered = sortMigrationFiles([
    { file: lifetimeName, directory: "database/migrations" },
    { file: baseName, directory: "database/migrations" },
  ]);
  assert.deepEqual(ordered.map((entry) => entry.file), [baseName, lifetimeName]);

  const runner = read("../scripts/migrate-database.mjs");
  assert.match(runner, /sortMigrationFiles\(files\)/);

  const schema = read("../database/schema.sql");
  assert.equal((schema.match(/CREATE TABLE IF NOT EXISTS public\.errand_live_share_links/g) || []).length, 1);
  assert.match(schema, /token_hash text NOT NULL UNIQUE CHECK \(token_hash ~ '\^\[a-f0-9\]\{64\}\$'\),/);
  assert.doesNotMatch(schema, /token_hash text NOT NULL UNIQUE CHECK \(token_hash ~ '\^\[a-f0-9\]\{64\}\nINSERT/);
});

test("Runner completion snapshot is stored before live GPS is deleted", () => {
  const statusRoute = read("../app/api/runner/jobs/[id]/status/route.ts");
  const customerRoute = read("../app/api/customer/errands/[id]/runner-location/route.ts");
  const migration = read("../apps/runner/database/migrations/2026-12-26-runner-completion-location-snapshots.sql");
  assert.match(statusRoute, /INSERT INTO public\.runner_job_completion_location_snapshots/);
  assert.match(statusRoute, /ON CONFLICT \(job_id\) DO NOTHING/);
  assert.ok(statusRoute.indexOf("INSERT INTO public.runner_job_completion_location_snapshots") < statusRoute.indexOf("DELETE FROM public.runner_live_locations"));
  assert.match(customerRoute, /j\.status = 'completed'/);
  assert.match(customerRoute, /public\.runner_job_completion_location_snapshots/);
  assert.match(migration, /job_id uuid PRIMARY KEY/);
  assert.match(migration, /captured_at timestamptz NOT NULL/);
});
