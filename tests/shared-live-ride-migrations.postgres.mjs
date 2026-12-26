import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import pg from "pg";

import { sortMigrationFiles } from "../scripts/migration-order.mjs";

const { Client } = pg;
const connectionString = process.env.TEST_DATABASE_URL;

if (!connectionString) {
  throw new Error("TEST_DATABASE_URL must point to the disposable CI PostgreSQL database.");
}

const migrationDirectory = "database/migrations";
const baseMigration = "2026-12-26-customer-shared-live-tracking.sql";
const lifetimeMigration = "2026-12-26-customer-shared-live-tracking-lifetime.sql";

const orderedSharedMigrations = sortMigrationFiles([
  { file: lifetimeMigration, directory: migrationDirectory },
  { file: baseMigration, directory: migrationDirectory },
]);

assert.deepEqual(
  orderedSharedMigrations.map((migration) => migration.file),
  [baseMigration, lifetimeMigration],
  "The live-share lifetime upgrade must run after the table-creation migration.",
);

const client = new Client({
  connectionString,
  application_name: "sami-shared-live-tracking-migration-ci",
});

try {
  await client.connect();

  // This CI database is disposable and starts empty.
  await client.query(`
    CREATE TABLE public.schema_migrations (
      version text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE public.users (
      id uuid PRIMARY KEY
    );
    CREATE TABLE public.errands (
      id uuid PRIMARY KEY,
      status text NOT NULL
    );
    CREATE TABLE public.runner_accounts (
      id uuid PRIMARY KEY
    );
    CREATE TABLE public.runner_jobs (
      id uuid PRIMARY KEY
    );
  `);

  const baseSql = await readFile(
    new URL(`../database/migrations/${baseMigration}`, import.meta.url),
    "utf8",
  );
  await client.query(baseSql);

  // Simulate a previously-created installation whose expiry column was NOT NULL.
  // Existing active links must become non-expiring and usable after the upgrade.
  const customerId = "10000000-0000-4000-8000-000000000001";
  const activeErrandId = "20000000-0000-4000-8000-000000000001";
  const terminalErrandId = "20000000-0000-4000-8000-000000000002";
  const activeLinkId = "30000000-0000-4000-8000-000000000001";
  const terminalLinkId = "30000000-0000-4000-8000-000000000002";

  await client.query("INSERT INTO public.users(id) VALUES ($1::uuid)", [customerId]);
  await client.query(
    "INSERT INTO public.errands(id, status) VALUES ($1::uuid, 'completion_submitted'), ($2::uuid, 'completed')",
    [activeErrandId, terminalErrandId],
  );
  await client.query(
    "ALTER TABLE public.errand_live_share_links ALTER COLUMN expires_at SET NOT NULL",
  );
  await client.query(
    `INSERT INTO public.errand_live_share_links
       (id, errand_id, created_by, token_hash, expires_at, revoked_at, created_at)
     VALUES
       ($1::uuid, $2::uuid, $3::uuid, $4, now() + interval '1 day', now() - interval '1 hour', now() - interval '2 days'),
       ($5::uuid, $6::uuid, $3::uuid, $7, now() + interval '1 day', now() - interval '1 hour', now() - interval '2 days')`,
    [
      activeLinkId,
      activeErrandId,
      customerId,
      "a".repeat(64),
      terminalLinkId,
      terminalErrandId,
      "b".repeat(64),
    ],
  );

  const lifetimeSql = await readFile(
    new URL(`../database/migrations/${lifetimeMigration}`, import.meta.url),
    "utf8",
  );
  await client.query(lifetimeSql);

  const expiryColumn = await client.query(
    `SELECT is_nullable
       FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'errand_live_share_links'
        AND column_name = 'expires_at'`,
  );
  assert.equal(expiryColumn.rows[0]?.is_nullable, "YES");

  const activeLink = await client.query(
    `SELECT expires_at, revoked_at
       FROM public.errand_live_share_links
      WHERE id = $1::uuid`,
    [activeLinkId],
  );
  assert.equal(activeLink.rows[0]?.expires_at, null);
  assert.equal(activeLink.rows[0]?.revoked_at, null);

  const terminalLink = await client.query(
    `SELECT expires_at, revoked_at
       FROM public.errand_live_share_links
      WHERE id = $1::uuid`,
    [terminalLinkId],
  );
  assert.ok(terminalLink.rows[0]?.expires_at);
  assert.ok(terminalLink.rows[0]?.revoked_at);

  const runnerSnapshotSql = await readFile(
    new URL(
      "../apps/runner/database/migrations/2026-12-26-runner-completion-location-snapshots.sql",
      import.meta.url,
    ),
    "utf8",
  );
  await client.query(runnerSnapshotSql);

  const snapshotTable = await client.query(
    "SELECT to_regclass('public.runner_job_completion_location_snapshots') AS table_name",
  );
  assert.equal(
    snapshotTable.rows[0]?.table_name,
    "runner_job_completion_location_snapshots",
  );

  const runnerId = "40000000-0000-4000-8000-000000000001";
  const runnerJobId = "50000000-0000-4000-8000-000000000001";
  await client.query("INSERT INTO public.runner_accounts(id) VALUES ($1::uuid)", [runnerId]);
  await client.query("INSERT INTO public.runner_jobs(id) VALUES ($1::uuid)", [runnerJobId]);
  await client.query(
    `INSERT INTO public.runner_job_completion_location_snapshots
       (job_id, runner_id, latitude, longitude, captured_at)
     VALUES ($1::uuid, $2::uuid, -1.286389, 36.817223, now())`,
    [runnerJobId, runnerId],
  );

  const snapshot = await client.query(
    `SELECT latitude, longitude
       FROM public.runner_job_completion_location_snapshots
      WHERE job_id = $1::uuid AND runner_id = $2::uuid`,
    [runnerJobId, runnerId],
  );
  assert.equal(Number(snapshot.rows[0]?.latitude), -1.286389);
  assert.equal(Number(snapshot.rows[0]?.longitude), 36.817223);

  console.log("Fresh PostgreSQL migration test passed: share table creation, lifetime upgrade, and Runner completion snapshot.");
} finally {
  await client.end().catch(() => undefined);
}
