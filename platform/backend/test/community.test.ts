import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { randomBytes, randomUUID } from "node:crypto";
import express from "express";
import { rackAddress } from "../../shared/smart-rack.js";

const directory = mkdtempSync(join(tmpdir(), "smartwall-community-test-"));
process.env.DATA_DIR = directory;
process.env.FIRMWARE_DIR = join(directory, "firmware");
const { api } = await import("../src/server.js");
const { assignPart, db, upsertTelemetry } = await import("../src/db.js");
const { smartBinAiRouter } = await import("../src/smart-bin-ai.js");

const app = express();
let modelRequests = 0;
app.use("/mock-ai", express.json(), smartBinAiRouter(async (url, init) => {
  assert.equal(url, "https://api.openai.com/v1/responses");
  const request = JSON.parse(String(init?.body));
  assert.equal(request.store, false);
  assert.equal(request.input[0].content[0].type, "input_image");
  assert(!("tools" in request));
  modelRequests++;
  return Response.json({status: "completed", output: [{type:"message", content:[{
    type:"output_text", text:JSON.stringify({name:"Washer", description:"Flat ring", category:"Fasteners", uncertainty:"Diameter unknown"})
  }]}]});
}));
app.use(api);
const server = app.listen(0, "127.0.0.1");
await once(server, "listening");
const address = server.address();
assert(address && typeof address !== "string");
const base = `http://127.0.0.1:${address.port}`;

after(async () => {
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
  db.close();
  rmSync(directory, { recursive: true, force: true });
});

async function request(path: string, method = "GET", value?: object, status = 200) {
  const response = await fetch(base + path, {method, ...(value instanceof FormData ? {body: value} : value ?
    {headers: {"Content-Type": "application/json"}, body: JSON.stringify(value)} : {})});
  assert.equal(response.status, status, await response.clone().text());
  return response;
}

test("placing discovered smart bins fills shelves safely and keeps unrelated addresses stable", async () => {
  await request("/api/community/wall", "PUT", {name:"Test rack", bays:2});
  const path = (bin: string) => `/api/community/positions/${bin}`;
  await request(path("unknown"), "PUT", {bay:1, shelf:1, size:"small"}, 404);
  for (const id of ["alpha","beta","gamma","delta"]) upsertTelemetry({binId:id, measurementStable:true});
  const large = {bay:1, shelf:1, size:"large"};
  await request(path("alpha"), "PUT", {...large, size:"euro"}, 400);
  const alpha = await (await request(path("alpha"), "PUT", large)).json();
  const beta = await (await request(path("beta"), "PUT", large)).json();
  const gamma = await (await request(path("gamma"), "PUT", large)).json();
  assert.deepEqual([alpha.offset,beta.offset,gamma.offset], [0,210,420]);
  await request(path("delta"), "PUT", large, 409);
  await request(path("alpha"), "DELETE");
  const recoloured = await (await request(path("beta"), "PUT", {...large, colour:"#123456"})).json();
  assert.equal(recoloured.offset, beta.offset);
  assert.equal(rackAddress(recoloured), "A-01-22");
  await request(path("delta"), "PUT", {...large, bay:2});
  await request("/api/community/wall", "PUT", {name:"Test rack", bays:1}, 409);
  await request("/api/community/setup/finish", "POST");
  const layout = await (await request("/api/community")).json();
  assert.equal(layout.wall.setupComplete, true);
  assert.equal(layout.positions.length,3);
});

test("restock policy and encrypted backup retain smart-rack inventory data", async () => {
  await request("/api/parts", "POST", {partId:"washer", name:"Washer", reorderLevel:1}, 201);
  await request("/api/community/restock/washer", "PUT", {threshold:12, target:11}, 400);
  await request("/api/community/restock/washer", "PUT", {threshold:12, target:30});
  const { policies } = await (await request("/api/community")).json();
  assert.deepEqual(policies, [{partId:"washer", threshold:12, target:30}]);
  const recoveryKey = randomBytes(32).toString("hex");
  const backup = await request("/api/settings/backup", "POST", { recoveryKey });
  const bytes = await backup.arrayBuffer();
  assert.equal(Buffer.from(bytes).subarray(0,5).toString(), "SWDB1");
  const review = new FormData();
  review.set("backup",new Blob([bytes]),"wall.aes256gcm");
  review.set("recoveryKey",recoveryKey);
  const result = await (await request("/api/settings/restore/preview","POST",review)).json();
  assert.deepEqual(result.counts, {parts:1,smartBins:4,events:0,bays:2,virtualBins:0});
  await request("/api/settings/restore/apply","POST",{id:result.id,confirm:false},400);
});

test("AI reviews photos for a discovered bin and never writes inventory", async () => {
  const before = db.prepare("SELECT count(*) AS n FROM parts").get()?.n;
  const image = "data:image/png;base64,iVBORw0KGgo=";
  await request("/mock-ai/bins/unknown/identify", "POST", {images:[image]}, 404);
  await request("/mock-ai/key", "PUT", {key: "sk-disposable-community-test-key"});
  const suggestion = await (await request("/mock-ai/bins/alpha/identify", "POST", {images:[image]})).json();
  assert.equal(suggestion.name, "Washer");
  assert.equal(modelRequests,1);
  assert.equal(db.prepare("SELECT count(*) AS n FROM parts").get()?.n, before);
  assert(!JSON.stringify(await (await request("/mock-ai")).json()).includes("sk-"));
});

test("catalogue details can be edited before assigning a bin and preserve classification and weight", async () => {
  const path = "/api/parts/catalogue-fixture";
  await request("/api/parts", "POST", {
    partId:"catalogue-fixture", name:"Ring", categoryPath:["Hardware","Rings","Plain"], unitWeightGrams:0.5
  }, 201);
  await request(path, "PATCH", {name:" ", category:"Hardware", description:""}, 400);
  const updated = await (await request(path,"PATCH",{name:"Plain ring", category:"Hardware", description:"Catalogue detail"})).json();
  assert.equal(updated.name,"Plain ring");
  assert.equal(updated.description,"Catalogue detail");
  assert.equal(updated.unit_weight_grams,0.5);
  assert.equal(updated.weight_calibrated,1);
  assert.deepEqual(JSON.parse(updated.category_path_json),["Hardware","Rings","Plain"]);
  const reclassified = await (await request(path,"PATCH",{
    name:"Plain ring", categoryPath:["Fasteners","Washers & Spacers","Flat Washers"], description:"Catalogue detail"
  })).json();
  assert.equal(reclassified.category,"Fasteners");
  assert.equal(reclassified.subcategory,"Washers & Spacers");
  assert.equal(reclassified.unit_weight_grams,0.5);
  assert.deepEqual(JSON.parse(reclassified.category_path_json),["Fasteners","Washers & Spacers","Flat Washers"]);
  await request(path,"PATCH",{name:"Plain ring",categoryPath:["Fasteners",""],description:""},400);
  await request("/api/parts/missing","PATCH",{name:"Missing", category:"Hardware", description:""},404);
});

test("virtual rack bins reserve space without stock and link without changing addresses", async () => {
  const path = "/api/community/virtual-bins";
  const config = {bay:2, shelf:8, size:"large", colour:"#f99963"};
  const virtual = await (await request(path, "POST", config, 201)).json();
  const second = await (await request(path, "POST", config, 201)).json();
  assert.equal(virtual.offset,0);
  assert.equal(second.offset,210);
  const layout = await (await request("/api/community")).json();
  assert.deepEqual(layout.virtualBins.map((position: {binId:string}) => position.binId),[virtual.binId,second.binId]);
  assert.equal(db.prepare("SELECT 1 FROM bins WHERE bin_id=?").get(virtual.binId),undefined);
  await request(`/api/community/positions/alpha`, "PUT", config);
  const thirdPhysical = await (await request("/api/community")).json();
  assert.equal(thirdPhysical.positions.find((position: {binId:string}) => position.binId==="alpha").offset,420);
  await request(`${path}/${virtual.binId}/link`, "POST", {binId:"alpha"}, 409);
  await request(`${path}/${virtual.binId}/link`, "POST", {binId:"not-connected"}, 409);
  upsertTelemetry({binId:"new-connected-bin", measurementStable:true});
  const linked = await (await request(`${path}/${virtual.binId}/link`, "POST", {binId:"new-connected-bin"})).json();
  assert.equal(rackAddress(linked),rackAddress(virtual));
  assert.equal(linked.colour,virtual.colour);
  const after = await (await request("/api/community")).json();
  assert.equal(after.virtualBins.length,1);
  assert.equal(after.virtualBins[0].offset,210);
});

test("simulated stock and lights stay separate from physical counts, and removal leaves a reusable dock", async () => {
  const slot = await (await request("/api/community/virtual-bins", "POST",
    {bay:1,shelf:6,size:"medium"}, 201)).json();
  const path = `/api/community/virtual-bins/${slot.binId}`;
  const before = await (await request("/api/dashboard")).json();

  await request(`${path}/contents`, "PUT", {partId:"washer",quantity:6});
  await request(`${path}/find`, "POST");
  assert((await (await request("/api/community")).json()).activity.some((event: {binId:string;action:string}) =>
    event.binId === slot.binId && event.action === "find"));
  await request(`${path}/move-stock`, "POST", {action:"pick",quantity:7}, 409);
  const picked = await (await request(`${path}/move-stock`, "POST", {action:"pick",quantity:2})).json();
  assert.equal(picked.quantity,4);
  const restocked = await (await request(`${path}/move-stock`, "POST", {action:"restock",quantity:3})).json();
  assert.equal(restocked.quantity,7);
  const staged = await (await request("/api/community")).json();
  assert(staged.virtualBins.some((bin: {binId:string;partId:string;quantity:number}) => bin.binId === slot.binId && bin.partId === "washer" && bin.quantity === 7));
  assert(staged.activity.some((event: {binId:string;action:string}) => event.binId === slot.binId && event.action === "restock"));
  const after = await (await request("/api/dashboard")).json();
  assert.deepEqual(after.summary,before.summary);
  assert.deepEqual(after.events,before.events);
  assert.equal(after.parts.find((part: {part_id:string}) => part.part_id === "washer").total_quantity,0);

  await request(path, "DELETE");
  const removed = await (await request("/api/community")).json();
  assert(!removed.virtualBins.some((bin: {binId:string}) => bin.binId === slot.binId));
  const dock = removed.emptyDocks.find((position: typeof slot) => rackAddress(position) === rackAddress(slot));
  assert.equal(dock.size,"medium");
  assert.equal(db.prepare("SELECT 1 FROM virtual_bin_stock WHERE bin_id=?").get(slot.binId),undefined);
  const recreated = await (await request(`/api/community/empty-docks/${dock.binId}/virtual`, "POST", undefined, 201)).json();
  assert.equal(rackAddress(recreated),rackAddress(slot));
});

test("receiving into a virtual bin assigns the component, updates simulated stock and records one receipt per request", async () => {
  const slot = await (await request("/api/community/virtual-bins", "POST", {bay:2, shelf:6, size:"small"}, 201)).json();
  const path = "/api/goods-in/virtual-intakes";
  const input = {binId:slot.binId, partId:"washer", raw:null, requestKey:randomUUID(), quantity:5};
  const realStock = await (await request("/api/dashboard")).json();
  await request(path, "POST", {...input, quantity:0}, 400);
  await request(path, "POST", {...input, raw:"unmapped-goods-in-fixture"}, 409);
  const receipt = await (await request(path, "POST", input, 201)).json();
  assert.equal(receipt.state, "completed");
  assert.equal(receipt.virtual, true);
  assert.equal(receipt.rack_address, rackAddress(slot));
  assert.equal(receipt.quantity_added, 5);
  assert.deepEqual(await (await request(path, "POST", input)).json(), receipt);
  await request(path, "POST", {...input, quantity:6}, 409);
  await request(path, "POST", {...input, requestKey:randomUUID(), partId:"catalogue-fixture"}, 409);

  const raw = "virtual-washer-scan";
  await request("/api/goods-in/map", "POST", {raw, partId:"washer", productVerified:true});
  await request(path, "POST", {...input, raw, requestKey:randomUUID(), quantity:3}, 201);
  await request(path, "POST", {...input, requestKey:randomUUID(), quantity:1_000_000}, 409);
  const layout = await (await request("/api/community")).json();
  const bin = layout.virtualBins.find((bin: typeof slot) => bin.binId === slot.binId);
  assert.equal(bin.partId, "washer");
  assert.equal(bin.quantity, 8);
  assert(layout.activity.some((event: {binId:string; action:string}) => event.binId === slot.binId && event.action === "restock"));

  await request(`/api/community/virtual-bins/${slot.binId}`, "DELETE");
  const { intakes } = await (await request("/api/goods-in")).json();
  assert.deepEqual(intakes.filter((row: typeof receipt) => row.bin_id === slot.binId).map((row: typeof receipt) => row.quantity_added), [3, 5]);
  const after = await (await request("/api/dashboard")).json();
  assert.deepEqual(after.parts, realStock.parts);
  assert.deepEqual(after.events, realStock.events);
});

test("taking a virtual bin out reserves its dock and keeps its assignment and count", async () => {
  const config = {bay:2, shelf:3, size:"small"};
  const slot = await (await request("/api/community/virtual-bins", "POST", config, 201)).json();
  const path = `/api/community/virtual-bins/${slot.binId}`;
  await request(`${path}/contents`, "PUT", {partId:"washer", quantity:20});
  await request(`${path}/presence`, "POST", {takenOut:true});
  await request(`${path}/presence`, "POST", {takenOut:true});
  await request(path, "PUT", {...config, shelf:4}, 409);
  await request(`${path}/find`, "POST", undefined, 409);
  await request(`${path}/link`, "POST", {binId:"new-connected-bin"}, 409);
  await request("/api/goods-in/virtual-intakes", "POST", {
    binId:slot.binId, partId:"washer", raw:null, requestKey:randomUUID(), quantity:2
  }, 409);
  const neighbour = await (await request("/api/community/virtual-bins", "POST", config, 201)).json();
  assert.equal(neighbour.offset, 110);

  await request(`${path}/move-stock`, "POST", {action:"pick", quantity:3});
  const getBin = async () => (await (await request("/api/community")).json()).virtualBins
    .find((bin: typeof slot) => bin.binId === slot.binId);
  const inUse = await getBin();
  assert.deepEqual(inUse, {...slot, takenOut:true, partId:"washer", quantity:17});
  await request(`${path}/presence`, "POST", {takenOut:false});
  assert.deepEqual(await getBin(), {...slot, partId:"washer", quantity:17});
  await request(path, "DELETE");
  assert.equal(await getBin(), undefined);
  await request(`${path}/presence`, "POST", {takenOut:false}, 404);
  assert.equal(db.prepare("SELECT count(*) AS count FROM virtual_bin_stock WHERE bin_id=?").get(slot.binId)?.count, 0);
  assert(db.prepare("SELECT 1 FROM parts WHERE part_id='washer'").get());
});

test("taking a smart bin out and returning it keeps the device assignment", async () => {
  const binId = "take-out-fixture";
  upsertTelemetry({binId, netWeightGrams:0, measurementStable:true});
  assignPart(binId, "washer", 0);
  const path = `/api/community/positions/${binId}`;
  const slot = await (await request(path, "PUT", {bay:2, shelf:5, size:"medium"})).json();
  await request(`${path}/presence`, "POST", {takenOut:true});
  const getPosition = async () => (await (await request("/api/community")).json()).positions
    .find((position: typeof slot) => position.binId === binId);
  assert.deepEqual(await getPosition(), {...slot, takenOut:true});
  await request("/api/goods-in/intakes", "POST", {binId, partId:"washer", raw:null, requestKey:randomUUID()}, 409);
  await request(`${path}/presence`, "POST", {takenOut:false});
  assert.deepEqual(await getPosition(), slot);
  await request(path, "DELETE");
  assert.equal(await getPosition(), undefined);
  assert.equal(db.prepare("SELECT part_id FROM bins WHERE bin_id=?").get(binId)?.part_id, "washer");
});


test("catalogue assignment refuses to overwrite another virtual component or reset simulated stock", async () => {
  const slot = await (await request("/api/community/virtual-bins", "POST", {bay:2, shelf:7, size:"small"}, 201)).json();
  const path = `/api/community/virtual-bins/${slot.binId}`;
  await request(`${path}/assign`, "POST", {partId:"missing"}, 404);
  assert.deepEqual(await (await request(`${path}/assign`, "POST", {partId:"washer"})).json(), {partId:"washer", quantity:0});
  await request(`${path}/move-stock`, "POST", {action:"restock", quantity:9});
  await request(`${path}/assign`, "POST", {partId:"catalogue-fixture"}, 409);
  assert.deepEqual(await (await request(`${path}/assign`, "POST", {partId:"washer"})).json(), {partId:"washer", quantity:9});
});

test("rack movement uses actual telemetry deltas independently of guide direction", async () => {
  const { trackRackTelemetry, rackMovements } = await import("../src/rack-activity.js");
  const payload = {binId:"movement-fixture", deviceState:"find", guidedAction:"pick"};
  trackRackTelemetry(payload.binId, payload);
  assert.equal(rackMovements().some(event => event.binId === payload.binId), false);
  trackRackTelemetry(payload.binId, payload, 3);
  const added = rackMovements().find(event => event.binId === payload.binId);
  assert.equal(added?.action, "restock");
  assert.equal(added?.quantity, 3);
  trackRackTelemetry(payload.binId, payload, -2);
  const picked = rackMovements().find(event => event.binId === payload.binId);
  assert.notEqual(picked?.id, added?.id);
  assert.equal(picked?.action, "pick");
  assert.equal(picked?.quantity, 2);
});
