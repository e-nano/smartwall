import { randomUUID } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { binSizes, fitBin, maxBays, shelvesPerBay, type RackBinPosition, type RackPosition } from "../../shared/smart-rack.js";
import { db, getAppSetting, getBinMeasurement, getPart, setAppSetting, withImmediateTransaction } from "./db.js";
import { clearRackActivity, rackActivity, rackMovements, recordRackMovement, showRackActivity } from "./rack-activity.js";
import { broadcast } from "./events.js";

const wallSchema = z.object({
  name: z.string().trim().min(1).max(80),
  bays: z.number().int().min(1).max(maxBays)
}).strict();
const positionSchema = z.object({
  bay: z.number().int().min(1).max(maxBays),
  shelf: z.number().int().min(1).max(shelvesPerBay),
  size: z.enum(["small", "medium", "large"]),
  colour: z.string().regex(/^#[0-9a-f]{6}$/i).optional()
}).strict();
const reorderSchema = z.object({
  threshold: z.number().int().min(0).max(1_000_000),
  target: z.number().int().min(0).max(1_000_000)
}).strict().refine(input => input.target === 0 || input.target > input.threshold, "Target stock must exceed the reorder threshold, or be zero to disable suggestions.");

db.exec(`
  CREATE TABLE IF NOT EXISTS smart_rack_positions (
    bin_id TEXT PRIMARY KEY REFERENCES bins(bin_id) ON DELETE CASCADE,
    bay INTEGER NOT NULL, shelf INTEGER NOT NULL, offset INTEGER NOT NULL,
    size TEXT NOT NULL CHECK(size IN ('small','medium','large')), colour TEXT NOT NULL,
    UNIQUE(bay,shelf,offset)
  );
  CREATE TABLE IF NOT EXISTS virtual_rack_positions (
    bin_id TEXT PRIMARY KEY,
    bay INTEGER NOT NULL, shelf INTEGER NOT NULL, offset INTEGER NOT NULL,
    size TEXT NOT NULL CHECK(size IN ('small','medium','large')), colour TEXT NOT NULL,
    UNIQUE(bay,shelf,offset)
  );
  CREATE TABLE IF NOT EXISTS empty_rack_positions (
    bin_id TEXT PRIMARY KEY,
    bay INTEGER NOT NULL, shelf INTEGER NOT NULL, offset INTEGER NOT NULL,
    size TEXT NOT NULL CHECK(size IN ('small','medium','large')), colour TEXT NOT NULL,
    UNIQUE(bay,shelf,offset)
  );
  CREATE TABLE IF NOT EXISTS virtual_bin_stock (
    bin_id TEXT PRIMARY KEY REFERENCES virtual_rack_positions(bin_id) ON DELETE CASCADE,
    part_id TEXT NOT NULL REFERENCES parts(part_id) ON DELETE CASCADE,
    quantity INTEGER NOT NULL CHECK(quantity BETWEEN 0 AND 1000000)
  );
  CREATE TABLE IF NOT EXISTS restock_targets (
    part_id TEXT PRIMARY KEY REFERENCES parts(part_id) ON DELETE CASCADE,
    target INTEGER NOT NULL CHECK(target >= 0)
  );
`);

function wall() {
  const saved = getAppSetting("smart_rack_wall");
  return { ...(saved ? wallSchema.parse(JSON.parse(saved)) : { name: "My workshop", bays: 2 }),
    setupComplete: getAppSetting("smart_rack_setup_complete") === "1" };
}

type PositionTable = "smart_rack_positions" | "virtual_rack_positions" | "empty_rack_positions";
type OccupiedTable = Exclude<PositionTable, "empty_rack_positions">;
const realTable = "smart_rack_positions";
const virtualTable = "virtual_rack_positions";
const emptyTable = "empty_rack_positions";

for (const table of [realTable, virtualTable]) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!columns.some(column => column.name === "taken_out")) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN taken_out INTEGER NOT NULL DEFAULT 0 CHECK(taken_out IN (0,1))`);
  }
}

function binPlacements(table: OccupiedTable): RackBinPosition[] {
  const rows = db.prepare(`SELECT bin_id AS binId, bay, shelf, offset, size, colour, taken_out
    FROM ${table} ORDER BY bay,shelf,offset`).all() as (RackPosition & {taken_out: number})[];
  return rows.map(({taken_out, ...position}) => taken_out ? {...position, takenOut:true} : position);
}

export function isBinTakenOut(kind: "physical" | "virtual", binId: string) {
  const table = kind === "virtual" ? virtualTable : realTable;
  return db.prepare(`SELECT taken_out FROM ${table} WHERE bin_id=?`).get(binId)?.taken_out === 1;
}

function positions(table: PositionTable) {
  return db.prepare(`SELECT bin_id AS binId, bay, shelf, offset, size, colour FROM ${table} ORDER BY bay,shelf,offset`).all() as RackPosition[];
}

function storePosition(table: PositionTable, { binId, bay, shelf, offset, size, colour }: RackPosition) {
  db.prepare(`
    INSERT INTO ${table} (bin_id,bay,shelf,offset,size,colour) VALUES (?,?,?,?,?,?)
    ON CONFLICT(bin_id) DO UPDATE SET bay=excluded.bay,shelf=excluded.shelf,offset=excluded.offset,size=excluded.size,colour=excluded.colour
  `).run(binId, bay, shelf, offset, size, colour);
}

function readPosition(table: PositionTable, binId: string) {
  return db.prepare(`SELECT bin_id AS binId, bay, shelf, offset, size, colour FROM ${table} WHERE bin_id=?`).get(binId) as RackPosition | undefined;
}

function overlaps(a: RackPosition, b: RackPosition) {
  return a.bay === b.bay && a.shelf === b.shelf &&
    a.offset < b.offset + binSizes[b.size].dock && b.offset < a.offset + binSizes[a.size].dock;
}

function clearCoveredDocks(position: RackPosition) {
  for (const dock of positions(emptyTable)) {
    if (overlaps(position, dock)) db.prepare("DELETE FROM empty_rack_positions WHERE bin_id=?").run(dock.binId);
  }
}

function leaveDock(position: RackPosition) {
  storePosition(emptyTable, { ...position, binId: "dock-" + randomUUID() });
}

function removeBin(table: OccupiedTable, binId: string) {
  withImmediateTransaction(() => {
    const position = readPosition(table, binId);
    if (!position) return;
    db.prepare(`DELETE FROM ${table} WHERE bin_id=?`).run(binId);
    leaveDock(position);
  });
  clearRackActivity(table === virtualTable ? "virtual" : "physical", binId);
}

function savePosition(table: OccupiedTable, binId: string, input: z.infer<typeof positionSchema>) {
  return withImmediateTransaction(() => {
    if (isBinTakenOut(table === virtualTable ? "virtual" : "physical", binId)) {
      return { error: "Return this bin to the rack before changing its position." };
    }
    const { bay, shelf, size, colour } = input;
    if (bay > wall().bays) return { error: "Add that bay first in Settings." };
    const own = positions(table);
    const previous = own.find(position => position.binId === binId);
    const other = positions(table === realTable ? virtualTable : realTable);
    const occupied = [...own.filter(position => position.binId !== binId), ...other]
      .filter(position => position.bay === bay && position.shelf === shelf);
    const previousOffset = previous?.bay === bay && previous.shelf === shelf ? previous.offset : undefined;
    const offset = fitBin(size, occupied, previousOffset);
    if (offset === null) return { error: "This shelf has no space for that bin size. Choose another shelf." };
    const position = { binId, bay, shelf, size, offset, colour: colour ?? binSizes[size].colour };
    storePosition(table, position);
    clearCoveredDocks(position);
    if (previous && !overlaps(previous, position)) leaveDock(previous);
    return { position };
  });
}

function connectBin(table: typeof virtualTable | typeof emptyTable, positionId: string, binId: string) {
  return withImmediateTransaction(() => {
    const position = readPosition(table, positionId);
    if (!position) return { status: 404, error: "Rack position not found." };
    if (table === virtualTable && isBinTakenOut("virtual", positionId)) {
      return { status: 409, error: "Return the virtual bin before linking a smart bin." };
    }
    if (!getBinMeasurement(binId)?.online) return { status: 409, error: "Connect the smart bin before placing it." };
    if (readPosition(realTable, binId)) return { status: 409, error: "Remove the smart bin’s current rack position first." };
    const linked = { ...position, binId };
    storePosition(realTable, linked);
    db.prepare(`DELETE FROM ${table} WHERE bin_id=?`).run(positionId);
    return { position: linked };
  });
}

const contentsSchema = z.object({
  partId: z.string().min(1).max(100).nullable(), quantity: z.number().int().min(0).max(1_000_000)
}).strict().refine(input => input.partId !== null || input.quantity === 0, "Assign a component before setting a quantity.");
const presenceSchema = z.object({ takenOut: z.boolean() }).strict();
const moveSchema = z.object({
  action: z.enum(["pick", "restock"]), quantity: z.number().int().positive().max(1_000_000)
}).strict();

function changed() { broadcast("community", {}); }

export function communityRouter() {
  const router = Router();
  router.get("/", (_request, response) => {
    const policies = db.prepare(`
      SELECT p.part_id AS partId, p.reorder_level AS threshold, r.target
      FROM parts p JOIN restock_targets r ON r.part_id=p.part_id
    `).all();
    const stock = db.prepare("SELECT bin_id AS binId, part_id AS partId, quantity FROM virtual_bin_stock").all() as {binId:string;partId:string;quantity:number}[];
    const byBin = new Map(stock.map(entry => [entry.binId, entry]));
    const virtualBins = binPlacements(virtualTable).map(position => {
      const contents = byBin.get(position.binId);
      return { ...position, partId: contents?.partId ?? null, quantity: contents?.quantity ?? 0 };
    });
    response.json({ wall: wall(), positions: binPlacements(realTable), virtualBins, emptyDocks: positions(emptyTable), activity: rackActivity(), movements: rackMovements(), policies });
  });
  router.put("/wall", (request, response) => {
    const input = wallSchema.parse(request.body);
    if ([...positions(realTable), ...positions(virtualTable)].some(position => position.bay > input.bays)) {
      return response.status(409).json({ error: "Move or remove the reserved rack positions in those bays first." });
    }
    withImmediateTransaction(() => {
      setAppSetting("smart_rack_wall", JSON.stringify(input));
      db.prepare("DELETE FROM empty_rack_positions WHERE bay>?").run(input.bays);
    });
    changed();
    response.json(wall());
  });
  router.post("/setup/finish", (_request, response) => {
    setAppSetting("smart_rack_setup_complete", "1");
    changed();
    response.json(wall());
  });
  for (const { route, table, kind } of [
    { route: "/positions/:binId/presence", table: realTable, kind: "physical" },
    { route: "/virtual-bins/:binId/presence", table: virtualTable, kind: "virtual" }
  ] as const) {
    router.post(route, (request, response) => {
      const { binId } = request.params;
      const { takenOut } = presenceSchema.parse(request.body);
      const result = db.prepare(`UPDATE ${table} SET taken_out=? WHERE bin_id=? AND taken_out<>?`)
        .run(Number(takenOut), binId, Number(takenOut));
      if (!result.changes && !readPosition(table, binId)) {
        return response.status(404).json({ error: "Rack position not found." });
      }
      if (result.changes) {
        clearRackActivity(kind, binId);
        changed();
      }
      response.json({ takenOut });
    });
  }
  router.get("/commands/:commandId", (request, response) => {
    const command = db.prepare("SELECT status,message FROM commands WHERE command_id=?").get(request.params.commandId);
    if (!command) return response.status(404).json({ error: "Command not found." });
    response.json(command);
  });
  router.put("/positions/:binId", (request, response) => {
    const binId = request.params.binId;
    if (!getBinMeasurement(binId)) return response.status(404).json({ error: "Connect the smart bin before placing it." });
    const result = savePosition(realTable, binId, positionSchema.parse(request.body));
    if (result.error) return response.status(409).json({ error: result.error });
    changed();
    response.json(result.position);
  });
  router.post("/virtual-bins", (request, response) => {
    const result = savePosition(virtualTable, "virtual-" + randomUUID(), positionSchema.parse(request.body));
    if (result.error) return response.status(409).json({ error: result.error });
    changed();
    response.status(201).json(result.position);
  });
  router.put("/virtual-bins/:virtualId", (request, response) => {
    const virtualId = request.params.virtualId;
    if (!positions(virtualTable).some(position => position.binId === virtualId)) {
      return response.status(404).json({ error: "Virtual bin not found." });
    }
    const result = savePosition(virtualTable, virtualId, positionSchema.parse(request.body));
    if (result.error) return response.status(409).json({ error: result.error });
    changed();
    response.json(result.position);
  });
  router.delete("/virtual-bins/:virtualId", (request, response) => {
    removeBin(virtualTable, request.params.virtualId);
    changed();
    response.json({ ok: true });
  });
  router.post("/virtual-bins/:virtualId/assign", (request, response) => {
    const { virtualId } = request.params;
    const { partId } = z.object({ partId: z.string().min(1).max(100) }).strict().parse(request.body);
    if (!readPosition(virtualTable, virtualId)) return response.status(404).json({ error: "Virtual bin not found." });
    if (!getPart(partId)) return response.status(404).json({ error: "Component not found." });
    const stock = db.prepare(`
      INSERT INTO virtual_bin_stock (bin_id, part_id, quantity) VALUES (?, ?, 0)
      ON CONFLICT(bin_id) DO UPDATE SET part_id=excluded.part_id
        WHERE virtual_bin_stock.part_id=excluded.part_id
      RETURNING part_id AS partId, quantity
    `).get(virtualId, partId);
    if (!stock) return response.status(409).json({ error: "Another component is already assigned to this bin." });
    changed();
    response.json(stock);
  });
  router.put("/virtual-bins/:virtualId/contents", (request, response) => {
    const { virtualId } = request.params;
    const { partId, quantity } = contentsSchema.parse(request.body);
    if (!readPosition(virtualTable, virtualId)) return response.status(404).json({ error: "Virtual bin not found." });
    if (partId && !getPart(partId)) return response.status(404).json({ error: "Component not found." });
    if (partId) {
      db.prepare(`
        INSERT INTO virtual_bin_stock VALUES (?,?,?)
        ON CONFLICT(bin_id) DO UPDATE SET part_id=excluded.part_id, quantity=excluded.quantity
      `).run(virtualId, partId, quantity);
    } else {
      db.prepare("DELETE FROM virtual_bin_stock WHERE bin_id=?").run(virtualId);
    }
    changed();
    response.json({ partId, quantity });
  });
  router.post("/virtual-bins/:virtualId/find", (request, response) => {
    const { virtualId } = request.params;
    if (!readPosition(virtualTable, virtualId)) return response.status(404).json({ error: "Virtual bin not found." });
    if (isBinTakenOut("virtual", virtualId)) return response.status(409).json({ error: "This virtual bin is out for use." });
    showRackActivity("virtual", virtualId, "find", 12_000, true);
    changed();
    response.json({ ok: true });
  });
  router.post("/virtual-bins/:virtualId/move-stock", (request, response) => {
    const { virtualId } = request.params;
    const { action, quantity } = moveSchema.parse(request.body);
    const delta = action === "pick" ? -quantity : quantity;
    const row = db.prepare(`
      UPDATE virtual_bin_stock SET quantity=quantity+? WHERE bin_id=? AND quantity+? BETWEEN 0 AND 1000000
      RETURNING quantity
    `).get(delta, virtualId, delta);
    if (!row) return response.status(409).json({ error: "Assign a component and enter a quantity that fits the simulated stock." });
    showRackActivity("virtual", virtualId, action, 4200);
    recordRackMovement("virtual", virtualId, delta);
    changed();
    response.json(row);
  });
  router.post("/virtual-bins/:virtualId/link", (request, response) => {
    const { virtualId } = request.params;
    const { binId } = z.object({ binId: z.string().min(1).max(100) }).strict().parse(request.body);
    const result = connectBin(virtualTable, virtualId, binId);
    if (result.error) return response.status(result.status ?? 409).json({ error: result.error });
    clearRackActivity("virtual", virtualId);
    changed();
    response.json(result.position);
  });
  router.post("/empty-docks/:dockId/link", (request, response) => {
    const { binId } = z.object({ binId: z.string().min(1).max(100) }).strict().parse(request.body);
    const result = connectBin(emptyTable, request.params.dockId, binId);
    if (result.error) return response.status(result.status ?? 409).json({ error: result.error });
    changed();
    response.json(result.position);
  });
  router.post("/empty-docks/:dockId/virtual", (request, response) => {
    const position = withImmediateTransaction(() => {
      const dock = readPosition(emptyTable, request.params.dockId);
      if (!dock) return null;
      const virtual = { ...dock, binId: "virtual-" + randomUUID() };
      storePosition(virtualTable, virtual);
      db.prepare("DELETE FROM empty_rack_positions WHERE bin_id=?").run(dock.binId);
      return virtual;
    });
    if (!position) return response.status(404).json({ error: "Empty dock not found." });
    changed();
    response.status(201).json(position);
  });
  router.delete("/empty-docks/:dockId", (request, response) => {
    db.prepare("DELETE FROM empty_rack_positions WHERE bin_id=?").run(request.params.dockId);
    changed();
    response.json({ ok: true });
  });
  router.delete("/positions/:binId", (request, response) => {
    removeBin(realTable, request.params.binId);
    changed();
    response.json({ ok: true });
  });
  router.put("/restock/:partId", (request, response) => {
    const partId = request.params.partId;
    const { threshold, target } = reorderSchema.parse(request.body);
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = db.prepare("UPDATE parts SET reorder_level=? WHERE part_id=?").run(threshold, partId);
      if (!result.changes) {
        db.exec("ROLLBACK");
        return response.status(404).json({ error: "Component not found." });
      }
      db.prepare("INSERT INTO restock_targets VALUES (?,?) ON CONFLICT(part_id) DO UPDATE SET target=excluded.target").run(partId, target);
      db.exec("COMMIT");
    } catch (error) { db.exec("ROLLBACK"); throw error; }
    changed();
    response.json({ partId, threshold, target });
  });
  return router;
}
