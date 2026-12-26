const MIGRATION_DEPENDENCIES = [
  [
    "2026-12-26-customer-shared-live-tracking.sql",
    "2026-12-26-customer-shared-live-tracking-lifetime.sql",
  ],
];

export function sortMigrationFiles(files) {
  const sorted = [...files].sort(
    (a, b) =>
      a.file.localeCompare(b.file) ||
      a.directory.localeCompare(b.directory),
  );

  // Move each dependent migration directly after its prerequisite without
  // changing the lexical order of unrelated migration files.
  for (const [prerequisiteFile, dependentFile] of MIGRATION_DEPENDENCIES) {
    const dependentIndex = sorted.findIndex(
      (migration) => migration.file === dependentFile,
    );
    const prerequisiteIndex = sorted.findIndex(
      (migration) => migration.file === prerequisiteFile,
    );

    if (
      prerequisiteIndex >= 0 &&
      dependentIndex >= 0 &&
      dependentIndex < prerequisiteIndex
    ) {
      const [dependent] = sorted.splice(dependentIndex, 1);
      const currentPrerequisiteIndex = sorted.findIndex(
        (migration) => migration.file === prerequisiteFile,
      );
      sorted.splice(currentPrerequisiteIndex + 1, 0, dependent);
    }
  }

  return sorted;
}
