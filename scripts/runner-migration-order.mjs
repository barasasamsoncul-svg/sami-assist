const MIGRATION_PRIORITY = new Map([
  ["2026-11-07-runner-initial-schema.sql", 0],
  ["2026-11-07-runner-email-auth.sql", 1],
  ["2026-11-27-runner-vehicle-management.sql", 2],
  ["2026-11-27-runner-vehicle-document-validity.sql", 3],
  ["2026-11-27-runner-document-expiry-capture.sql", 4],
  ["2026-12-28-runner-reputation-performance.sql", 5],
  ["2026-12-28-runner-reputation-performance-audit-fixes.sql", 6],
  ["2026-12-28-runner-reputation-performance-policy-enforcement.sql", 7],
  ["2026-12-28-runner-dispatch-offer-attempt-history.sql", 8],
  ["2026-12-28-runner-dispatch-cancellation-snapshot-precision.sql", 9],
]);

export function sortRunnerMigrationFiles(files) {
  return [...files].sort((a, b) => {
    const dateA = a.slice(0, 10);
    const dateB = b.slice(0, 10);
    if (dateA !== dateB) return dateA.localeCompare(dateB);

    const priorityA = MIGRATION_PRIORITY.get(a);
    const priorityB = MIGRATION_PRIORITY.get(b);
    if (priorityA !== undefined && priorityB !== undefined) {
      return priorityA - priorityB;
    }
    if (priorityA !== undefined) return -1;
    if (priorityB !== undefined) return 1;
    return a.localeCompare(b);
  });
}
