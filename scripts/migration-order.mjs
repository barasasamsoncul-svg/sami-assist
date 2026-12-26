const MIGRATION_PRIORITY = new Map([
  ["2026-12-26-customer-shared-live-tracking.sql", 0],
  ["2026-12-26-customer-shared-live-tracking-lifetime.sql", 1],
]);

export function sortMigrationFiles(files) {
  return [...files].sort((a, b) => {
    const dateA = a.file.slice(0, 10);
    const dateB = b.file.slice(0, 10);

    if (dateA !== dateB) {
      return dateA.localeCompare(dateB);
    }

    const priorityA = MIGRATION_PRIORITY.get(a.file);
    const priorityB = MIGRATION_PRIORITY.get(b.file);

    if (priorityA !== undefined && priorityB !== undefined) {
      return priorityA - priorityB;
    }

    return a.file.localeCompare(b.file) ||
      a.directory.localeCompare(b.directory);
  });
}
