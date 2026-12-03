import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { resolve, join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";

const directory = resolve(process.env.DATA_DIR ?? "./data");
export const restorePreviewDir = join(directory, ".restore-preview");
export const restorePendingDir = join(directory, ".restore-pending");
export const restoreDatabaseName = "candidate.sqlite";
export const restoreQueued = () => existsSync(restorePendingDir);

function openRestoreDatabase(path: string) {
  const source = new DatabaseSync(path, { readOnly: true });
  source.exec("PRAGMA trusted_schema = OFF");
  return source;
}

async function copyDatabase(sourcePath: string, destination: string) {
  const source = openRestoreDatabase(sourcePath);
  try { await backup(source, destination); }
  finally { source.close(); }
}

export async function applyPendingRestore(database: string): Promise<"restored" | "failed" | null> {
  // Unconfirmed uploads never survive a restart.
  rmSync(restorePreviewDir, { recursive: true, force: true });
  if (!restoreQueued()) return null;
  const pending = join(restorePendingDir, restoreDatabaseName);
  const previous = join(restorePendingDir, "before-restore.sqlite");
  const archiveRoot = join(directory, ".restore-history");
  let attemptingReplacement = false;
  let result: "restored" | "failed" = "restored";
  try {
    mkdirSync(archiveRoot, { recursive: true, mode: 0o700 });
    if (!existsSync(previous)) {
      const working = openRestoreDatabase(database);
      const temporary = previous + ".tmp";
      try {
        rmSync(temporary, { force: true });
        working.prepare("VACUUM INTO ?").run(temporary);
        chmodSync(temporary, 0o600);
        renameSync(temporary, previous);
      } finally { working.close(); }
    }
    // SQLite copies in a transaction and keeps existing readers and WAL coordinated.
    attemptingReplacement = true;
    await copyDatabase(pending, database);
  } catch {
    if (attemptingReplacement) await copyDatabase(previous, database);
    result = "failed";
    console.error("[RESTORE] Could not restore the backup. The previous database is in use.");
  }
  const archive = join(archiveRoot, `${new Date().toISOString().replace(/[:.]/g, "-")}-${randomUUID()}`);
  renameSync(restorePendingDir, archive);
  rmSync(join(archive, restoreDatabaseName), { force: true });
  return result;
}
