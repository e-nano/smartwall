import { api, jsonRequest } from "../api";
import type { Dashboard, Bin } from "../types";
import { rackAddress, type RackBinPosition, type RackPosition } from "../../../shared/smart-rack.js";

export type Wall = { name: string; bays: number; setupComplete: boolean };
export type Policy = { partId: string; threshold: number; target: number };
export type VirtualBin = RackBinPosition & { partId: string | null; quantity: number };
export type RackAction = "find" | "pick" | "restock";
export type RackActivity = { binId: string; kind: "physical" | "virtual"; action: RackAction; until: number };
export type RackMovement = { id: string; binId: string; kind: "physical" | "virtual"; action: "pick" | "restock"; quantity: number; until: number };
export type Layout = {
  wall: Wall; positions: RackBinPosition[]; virtualBins: VirtualBin[]; emptyDocks: RackPosition[];
  activity: RackActivity[]; movements?: RackMovement[]; policies: Policy[];
};
export type Assistant = { configured: boolean; saved: boolean; model: string };
export type WallState = { layout: Layout; dashboard: Dashboard; assistant: Assistant };
export type Run = (path: string, method?: string, data?: unknown) => Promise<void>;

export function virtualBinsByPart(bins: VirtualBin[]) {
  const assignments = new Map<string, VirtualBin[]>();
  for (const bin of bins) {
    if (!bin.partId) continue;
    const assigned = assignments.get(bin.partId);
    if (assigned) assigned.push(bin);
    else assignments.set(bin.partId, [bin]);
  }
  return assignments;
}

export function binLocation(position: RackBinPosition) {
  return position.takenOut ? `${rackAddress(position)} (in use)` : rackAddress(position);
}

export function rackBinPath(kind: "physical" | "virtual", binId: string) {
  return `/api/community/${kind === "virtual" ? "virtual-bins" : "positions"}/${idPath(binId)}`;
}

export const idPath = encodeURIComponent;
export const errorMessage = (error: unknown) => error instanceof Error ? error.message : "The request failed.";
export const currentCount = (bin: Bin) => bin.online && bin.part_id && bin.estimated_quantity !== null ? bin.estimated_quantity : null;

// A manually entered calibration sample becomes live only after device telemetry arrives.
export function confirmedLiveCount(bin: Bin) {
  if (currentCount(bin) === null || !bin.telemetry_json) return null;
  try {
    const reported = JSON.parse(bin.telemetry_json) as { partId?: string; estimatedQuantity?: number; measurementStable?: boolean };
    return reported.measurementStable === true && reported.partId === bin.part_id &&
      typeof reported.estimatedQuantity === "number" ? reported.estimatedQuantity : null;
  } catch { return null; }
}

export function newPartId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return "part-" + Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function state(): Promise<WallState> {
  const [layout, dashboard, assistant] = await Promise.all([
    api<Layout>("/api/community"), api<Dashboard>("/api/dashboard"), api<Assistant>("/api/smart-bin-ai")
  ]);
  return { layout, dashboard, assistant };
}

export async function confirmedCommand(binId: string, command: "tare" | "calibrate", options: object = {}) {
  const { commandId } = await api<{ commandId: string }>(`/api/bins/${idPath(binId)}/${command}`, jsonRequest("POST", options));
  const expires = Date.now() + 55_000;
  while (Date.now() < expires) {
    const result = await api<{status: string; message: string | null}>(`/api/community/commands/${commandId}`);
    if (result.status === "completed") return;
    if (result.status === "failed") throw new Error(result.message || "The bin could not complete the command.");
    await new Promise(resolve => setTimeout(resolve, 750));
  }
  throw new Error("The bin did not confirm the command. Check that the bin is online, then try again.");
}
