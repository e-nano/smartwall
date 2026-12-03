import { createDecipheriv, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream, mkdirSync, renameSync, rmSync } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { DatabaseSync } from "node:sqlite";
import { Router, type Request } from "express";
import multer from "multer";
import { db, getAppSetting } from "./db.js";
import { administrator, authenticationRequired, sessionFor } from "./local-auth.js";
import { restoreDatabaseName, restorePendingDir, restorePreviewDir, restoreQueued } from "./restore-storage.js";

const stagedFile = join(restorePreviewDir, restoreDatabaseName);
const reviewLifetime = 10 * 60_000;
const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, callback) => callback(null, restorePreviewDir),
    filename: (_req, _file, callback) => callback(null, "encrypted.swdb1")
  }),
  limits: { fileSize: 1024 * 1024 * 1024, files: 1, fields: 1, fieldSize: 256, parts: 3 }
}).single("backup");

function recoveryKey(input: unknown) {
  if (typeof input !== "string") return null;
  const value = input.trim();
  if (/^[0-9a-f]{64}$/i.test(value)) return Buffer.from(value, "hex");
  if (/^[A-Za-z0-9+/]{43}=?$/.test(value)) {
    const key = Buffer.from(value, "base64");
    if (key.length === 32) return key;
  }
  return null;
}

function readTables(connection: DatabaseSync) {
  return new Set(connection.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(row => row.name));
}

function summary(file: string) {
  const connection = new DatabaseSync(file, { readOnly: true });
  try {
    connection.exec("PRAGMA trusted_schema = OFF");
    const integrity = connection.prepare("PRAGMA quick_check").all();
    if (integrity.length !== 1 || integrity[0]?.quick_check !== "ok") throw new Error("Database integrity check failed");
    const parts = Number(connection.prepare("SELECT count(part_id) AS n FROM parts").get()?.n);
    const smartBins = Number(connection.prepare("SELECT count(bin_id) AS n FROM bins").get()?.n);
    const events = Number(connection.prepare("SELECT count(event_id) AS n FROM inventory_events").get()?.n);
    connection.prepare("SELECT setting_key, setting_value, updated_at FROM app_settings LIMIT 0").all();
    const savedWall = connection.prepare("SELECT setting_value FROM app_settings WHERE setting_key='smart_rack_wall'").get();
    const bays = savedWall ? Number(JSON.parse(String(savedWall.setting_value)).bays) : 0;
    const virtualBins = readTables(connection).has("virtual_rack_positions")
      ? Number(connection.prepare("SELECT count(*) AS n FROM virtual_rack_positions").get()?.n) : 0;
    return { parts, smartBins, events, bays, virtualBins };
  } finally { connection.close(); }
}

function prepareForThisStation() {
  const currentAdmin = administrator();
  const installationId = getAppSetting("cloud_sync_installation_id");
  const mqttRequired = getAppSetting("mqtt_credentials_required");
  const connection = new DatabaseSync(stagedFile);
  try {
    connection.exec("PRAGMA trusted_schema = OFF; BEGIN IMMEDIATE");
    const tables = readTables(connection);
    connection.exec(`
      CREATE TABLE IF NOT EXISTS local_admin (
        id INTEGER PRIMARY KEY CHECK(id=1), username TEXT NOT NULL,
        salt TEXT NOT NULL, password_hash TEXT NOT NULL
      );
      DELETE FROM local_admin;
    `);
    if (currentAdmin) connection.prepare("INSERT INTO local_admin VALUES (1, ?, ?, ?)").run(
      currentAdmin.username, currentAdmin.salt, currentAdmin.password_hash);
    if (tables.has("local_sessions")) connection.exec("DELETE FROM local_sessions");
    if (tables.has("local_login_limits")) connection.exec("DELETE FROM local_login_limits");
    connection.exec("DELETE FROM app_settings WHERE setting_key GLOB 'cloud_sync_*' OR setting_key='mqtt_credentials_required'");
    const set = connection.prepare(`
      INSERT INTO app_settings (setting_key,setting_value,updated_at) VALUES (?,?,?)
      ON CONFLICT(setting_key) DO UPDATE SET setting_value=excluded.setting_value, updated_at=excluded.updated_at
    `);
    const now = new Date().toISOString();
    set.run("cloud_sync_enabled", "0", now);
    if (installationId) set.run("cloud_sync_installation_id", installationId, now);
    if (mqttRequired) set.run("mqtt_credentials_required", mqttRequired, now);
    connection.exec("UPDATE bins SET online=0");
    if (tables.has("sync_outbox")) connection.exec("DELETE FROM sync_outbox");
    connection.exec("COMMIT");
  } finally { connection.close(); }
}

type Preview = { id: string; owner: string; expiresAt: number; counts: ReturnType<typeof summary> };

export function settingsRestoreRouter(restart: () => void = () => setTimeout(() => process.exit(0), 250)) {
  const router = Router();
  let staged: Preview | undefined;
  let uploading = false;
  const clearReview = () => {
    staged = undefined;
    rmSync(restorePreviewDir, { recursive: true, force: true });
  };
  const owner = (request: Request) => sessionFor(request)?.token_hash ?? "local-loopback";

  router.post("/preview", (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (uploading || restoreQueued()) return res.status(409).json({ error: "A restore is already in progress." });
    uploading = true;
    const requestedBy = owner(req);
    try {
      clearReview();
      mkdirSync(restorePreviewDir, { mode: 0o700 });
    } catch {
      uploading = false;
      return res.status(500).json({ error: "Could not prepare space for the backup." });
    }
    upload(req, res, async uploadError => {
      try {
        if (uploadError) {
          return res.status(400).json({ error: "Upload one encrypted Wall backup, up to 1 GB." });
        }
        const key = recoveryKey(req.body?.recoveryKey);
        const input = req.file;
        if (!key || !input || input.size < 34) return res.status(400).json({ error: "Choose an encrypted Wall backup and enter its recovery key." });
        const header = Buffer.alloc(33);
        const file = await open(input.path, "r");
        try { await file.read(header, 0, header.length, 0); }
        finally { await file.close(); }
        if (header.subarray(0, 5).toString() !== "SWDB1") return res.status(400).json({ error: "This file is not an encrypted Wall backup." });
        try {
          const cipher = createDecipheriv("aes-256-gcm", key, header.subarray(5, 17));
          cipher.setAuthTag(header.subarray(17, 33));
          await pipeline(createReadStream(input.path, { start: header.length }), cipher,
            createWriteStream(stagedFile, { flags: "wx", mode: 0o600 }));
        } catch {
          return res.status(400).json({ error: "Could not open this backup. Check the recovery key and file." });
        }
        rmSync(input.path);
        if (authenticationRequired() && sessionFor(req)?.token_hash !== requestedBy) {
          return res.status(401).json({ error: "Your session changed. Sign in and select the backup again." });
        }
        let counts: ReturnType<typeof summary>;
        try { counts = summary(stagedFile); }
        catch { return res.status(400).json({ error: "The file does not contain a valid Wall database." }); }
        const preview = { id: randomUUID(), owner: requestedBy, expiresAt: Date.now() + reviewLifetime, counts };
        staged = preview;
        setTimeout(() => { if (staged === preview && !uploading) clearReview(); }, reviewLifetime).unref();
        res.json({ id: preview.id, counts });
      } catch {
        if (!res.headersSent) res.status(500).json({ error: "Could not prepare this backup for restore." });
      } finally {
        if (!staged) clearReview();
        uploading = false;
      }
    });
  });

  router.post("/apply", (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (uploading || restoreQueued()) return res.status(409).json({ error: "A restore is already in progress." });
    if (req.body?.confirm !== true) return res.status(400).json({ error: "Confirm that the backup should replace the current local data." });
    if (!staged || staged.owner !== owner(req) || staged.id !== req.body?.id || staged.expiresAt <= Date.now()) {
      return res.status(409).json({ error: "The backup review expired or your session changed. Select the file again." });
    }
    try {
      prepareForThisStation();
      renameSync(restorePreviewDir, restorePendingDir);
      staged = undefined;
      res.status(202).json({ restarting: true });
      restart();
    } catch {
      clearReview();
      res.status(500).json({ error: "Could not schedule the restore. Your current Wall data is intact." });
    }
  });
  return router;
}
