import { createCipheriv, randomBytes } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import type { RequestHandler } from "express";
import { z } from "zod";
import { createDatabaseSnapshot } from "./db.js";

const requestSchema = z.object({ recoveryKey: z.string().regex(/^[a-fA-F0-9]{64}$/) }).strict();
let exporting = false;

export const downloadSettingsBackup: RequestHandler = async (request, response, next) => {
  const input = requestSchema.safeParse(request.body);
  if (!input.success) {
    response.status(400).json({ error: "A 64-character recovery key is required." });
    return;
  }
  if (exporting) {
    response.status(409).json({ error: "A backup download is already running. Try again when it finishes." });
    return;
  }
  exporting = true;
  let dir: string | undefined;
  const cleanup = async () => {
    try { if (dir) await rm(dir, { recursive: true, force: true }); }
    catch { console.error("[BACKUP] Could not remove a temporary backup."); }
    finally { exporting = false; }
  };
  try {
    dir = await mkdtemp(join(tmpdir(), "ewall-backup-"));
    const snapshot = join(dir, "wall.sqlite");
    const output = join(dir, "wall.sqlite.aes256gcm");
    createDatabaseSnapshot(snapshot);
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", Buffer.from(input.data.recoveryKey, "hex"), iv);
    const header = Buffer.concat([Buffer.from("SWDB1"), iv, Buffer.alloc(16)]);
    const file = await open(output, "wx", 0o600);
    try {
      await file.write(header, 0, header.length, 0);
      await pipeline(createReadStream(snapshot), cipher, createWriteStream(output, { flags: "r+", start: header.length }));
      await file.write(cipher.getAuthTag(), 0, 16, header.length - 16);
    } finally { await file.close(); }
    await rm(snapshot);
    const date = new Date().toISOString().slice(0, 10);
    response.setHeader("Cache-Control", "no-store");
    response.type("application/octet-stream");
    response.download(output, `e-wall-full-backup-${date}.sqlite.aes256gcm`, error => {
      void cleanup();
      if (error && !response.destroyed) next(error);
    });
  } catch (error) {
    await cleanup();
    next(error);
  }
};
