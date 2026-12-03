import { randomUUID } from "node:crypto";
import type { JsonRecord } from "./db.js";

type Action = "find" | "pick" | "restock";
type Kind = "physical" | "virtual";
type Activity = { binId: string; kind: Kind; action: Action; until: number; guided: boolean };

const activities = new Map<string, Activity>();
type Movement = { id: string; binId: string; kind: Kind; action: "pick" | "restock"; quantity: number; until: number };
const movements = new Map<string, Movement>();
const key = (kind: Kind, binId: string) => `${kind}:${binId}`;

export function clearRackActivity(kind: Kind, binId: string) {
  activities.delete(key(kind, binId));
}

export function showRackActivity(kind: Kind, binId: string, action: Action, durationMs: number, guided = false) {
  activities.set(key(kind, binId), { binId, kind, action, until: Date.now() + durationMs, guided });
}

export function rackActivity() {
  const now = Date.now();
  for (const [id, activity] of activities) if (activity.until <= now) activities.delete(id);
  return [...activities.values()];
}

export function recordRackMovement(kind: Kind, binId: string, delta: number) {
  if (!delta) return;
  movements.set(key(kind, binId), {
    id: randomUUID(), binId, kind, action: delta < 0 ? "pick" : "restock",
    quantity: Math.abs(delta), until: Date.now() + 3400
  });
}

export function rackMovements() {
  const now = Date.now();
  for (const [id, movement] of movements) if (movement.until <= now) movements.delete(id);
  return [...movements.values()];
}

export function acknowledgeRackGuide(binId: string, command: JsonRecord) {
  if (command.active === false) return clearRackActivity("physical", binId);
  const action = command.action === "pick" || command.action === "restock" ? command.action : "find";
  const duration = typeof command.timeoutSeconds === "number" ? command.timeoutSeconds : 60;
  showRackActivity("physical", binId, action, Math.min(3600, Math.max(1, duration)) * 1000, true);
}

export function trackRackTelemetry(binId: string, telemetry: JsonRecord, delta?: number) {
  if (delta) recordRackMovement("physical", binId, delta);
  const current = activities.get(key("physical", binId));
  if (telemetry.deviceState === "find") {
    const action = telemetry.guidedAction === "pick" || telemetry.guidedAction === "restock" ? telemetry.guidedAction : "find";
    if (current?.guided && current.action === action && current.until > Date.now() + 8000) return;
    showRackActivity("physical", binId, action, 15_000, true);
  } else if (delta) {
    showRackActivity("physical", binId, delta < 0 ? "pick" : "restock", 4200);
  } else if (typeof telemetry.deviceState === "string" && current?.guided) {
    clearRackActivity("physical", binId);
  }
}
