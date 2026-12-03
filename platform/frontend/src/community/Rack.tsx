import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Button, Empty, Form, Input, Popconfirm, Segmented, Select, Space, Tag } from "antd";
import { Lightbulb, Plus, Search } from "lucide-react";
import { bayName, binSizes, endClearance, rackAddress, shelfWidth, shelvesPerBay, type BinSize, type RackBinPosition, type RackPosition } from "../../../shared/smart-rack.js";
import { componentCategoryPath } from "../categoryPaths";
import type { Bin, Part } from "../types";
import { Rack3D, type CameraFocus, type RackTile } from "./Rack3D";
import { currentCount, rackBinPath, type Layout, type Run } from "./model";

const pct = (mm: number) => `${mm / shelfWidth * 100}%`;
const shelfNumbers = Array.from({ length: shelvesPerBay }, (_, index) => index + 1);

type Placement = Pick<RackPosition, "bay" | "shelf" | "size" | "colour">;

export function PlacementForm({ bin, layout, run, onDone }: { bin: Bin; layout: Layout; run: Run; onDone?: () => void }) {
  const existing = layout.positions.find(position => position.binId === bin.bin_id);
  return <PositionEditor layout={layout} existing={existing} onDone={onDone}
    save={values => run(rackBinPath("physical", bin.bin_id), "PUT", values)} button={existing ? "Save position" : "Place bin"} />;
}

export function VirtualPlacement({ layout, run, existing, onDone }: { layout: Layout; run: Run; existing?: RackPosition; onDone?: () => void }) {
  const path = existing ? rackBinPath("virtual", existing.binId) : "/api/community/virtual-bins";
  return <PositionEditor layout={layout} existing={existing} onDone={onDone}
    save={values => run(path, existing ? "PUT" : "POST", values)}
    button={existing ? "Save position" : "Place virtual bin"} />;
}

export function RackBinActions({ position, kind, run, onRemoved }: {
  position: RackBinPosition; kind: "physical" | "virtual"; run: Run; onRemoved: () => void;
}) {
  const [pending, setPending] = useState(false);
  const path = rackBinPath(kind, position.binId);
  const virtual = kind === "virtual";
  const presenceLabel = position.takenOut ? "Return to rack" : "Take out for use";
  const removeLabel = virtual ? "Delete virtual bin" : "Remove rack position";
  async function change(method: "POST" | "DELETE") {
    setPending(true);
    try {
      if (method === "POST") await run(`${path}/presence`, "POST", { takenOut: !position.takenOut });
      else { await run(path, "DELETE"); onRemoved(); }
    } catch { /* The workspace reports the error. */ }
    finally { setPending(false); }
  }
  return <>
    <p className="community-muted">{position.takenOut ?
      `Out for use. Rack position ${rackAddress(position)} is reserved for this bin.` :
      "Taking the bin out keeps its contents and reserves its rack position."}</p>
    <Space wrap>
      <Button type={position.takenOut ? "primary" : "default"} aria-label={presenceLabel} loading={pending} onClick={() => void change("POST")}>
        {presenceLabel}
      </Button>
      <Popconfirm title={`${removeLabel}?`} description={virtual ? "Deletes the virtual bin, its component assignment and its simulated count." :
        "Frees this rack position. The smart bin stays in your inventory."}
        okText={virtual ? "Delete bin" : "Remove position"} okButtonProps={{ danger: true }} onConfirm={() => change("DELETE")}>
        <Button danger disabled={pending}>{removeLabel}</Button>
      </Popconfirm>
    </Space>
  </>;
}

function PositionEditor({ layout, existing, save, button, onDone }: {
  layout: Layout; existing?: RackPosition; save: (values: Placement) => Promise<void>; button: string; onDone?: () => void;
}) {
  const [form] = Form.useForm<Placement>();
  const [busy, setBusy] = useState(false);
  return <Form form={form} layout="vertical" requiredMark={false}
    initialValues={{ bay: existing?.bay ?? 1, shelf: existing?.shelf ?? 1, size: existing?.size ?? "small", colour: existing?.colour ?? binSizes.small.colour }}
    onFinish={async values => {
      setBusy(true);
      try { await save(values); onDone?.(); }
      catch { /* The main view reports the error. */ }
      finally { setBusy(false); }
    }}>
    <div className="community-fields">
      <Form.Item name="bay" label="Bay"><Select options={Array.from({ length: layout.wall.bays }, (_, i) => ({ value: i + 1, label: `Bay ${bayName(i + 1)}` }))} /></Form.Item>
      <Form.Item name="shelf" label="Shelf"><Select options={shelfNumbers.map(number => ({value: number, label: `Shelf ${number}`}))} /></Form.Item>
      <Form.Item name="size" label="Bin size"><Select options={Object.entries(binSizes).map(([size, spec]) => ({value: size, label: `${spec.label} · ${spec.body} mm`}))}
        onChange={(size: BinSize) => form.setFieldValue("colour", binSizes[size].colour)} /></Form.Item>
      <Form.Item name="colour" label="Bin colour"><Input type="color" /></Form.Item>
    </div>
    <Button type="primary" htmlType="submit" loading={busy}>{button}</Button>
  </Form>;
}

export function Rack({ layout, bins, parts, openBin, openVirtual, openDock, addVirtual, flashBin, run, inspector }: {
  layout: Layout; bins: Bin[]; parts: Part[];
  openBin: (binId: string) => void; openVirtual: (binId: string) => void; openDock: (dockId: string) => void; addVirtual: () => void;
  flashBin: (binId: string, kind: "physical" | "virtual") => Promise<void>; run: Run; inspector?: ReactNode;
}) {
  const [search, setSearch] = useState("");
  const [cameraFocus, setCameraFocus] = useState<CameraFocus>();
  const [locatedBin, setLocatedBin] = useState<{ key: string; until: number }>();
  const [flashingBin, setFlashingBin] = useState<string>();
  const stage = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<"3D" | "Front">(() => {
    try { return localStorage.getItem("smartwall-rack-view") === "Front" ? "Front" : "3D"; }
    catch { return "3D"; }
  });
  const [clock, tick] = useState(Date.now);
  useEffect(() => {
    const now = Date.now();
    const expiries = [...layout.activity, ...(layout.movements ?? [])].map(entry => entry.until);
    if (locatedBin) expiries.push(locatedBin.until);
    const expiry = Math.min(...expiries.filter(until => until > now));
    if (!Number.isFinite(expiry)) return;
    const timer = window.setTimeout(() => tick(Date.now()), expiry - now + 5);
    return () => window.clearTimeout(timer);
  }, [layout.activity, layout.movements, locatedBin, clock]);

  const binById = new Map(bins.map(bin => [bin.bin_id, bin]));
  const partById = new Map(parts.map(part => [part.part_id, part]));
  const activity = new Map(layout.activity.filter(entry => entry.until > Date.now())
    .map(entry => [`${entry.kind}:${entry.binId}`, entry.action]));
  const movements = new Map((layout.movements ?? []).filter(entry => entry.until > Date.now())
    .map(entry => [`${entry.kind}:${entry.binId}`, entry]));
  const placed = new Set(layout.positions.map(position => position.binId));
  const smartOnRack = layout.positions.filter(position => !position.takenOut).length;
  const virtualOnRack = layout.virtualBins.filter(position => !position.takenOut).length;
  const hasBinsInUse = smartOnRack < layout.positions.length || virtualOnRack < layout.virtualBins.length;
  const locatedKey = locatedBin && locatedBin.until > Date.now() ? locatedBin.key : undefined;
  const needle = search.trim().toLowerCase();
  function matches(label: string, id: string, partId?: string | null, position?: RackPosition) {
    const part = partId ? partById.get(partId) : undefined;
    return !needle || [label, id, ...(part ? componentCategoryPath(part) : []), position && rackAddress(position)]
      .some(value => value?.toLowerCase().includes(needle));
  }
  const unplaced = bins.filter(bin => !placed.has(bin.bin_id) && matches(bin.part_name ?? bin.bin_id, bin.bin_id, bin.part_id));
  const tiles: RackTile[] = [
    ...layout.positions.map(position => {
      const bin = binById.get(position.binId);
      const label = bin?.part_name ?? position.binId;
      const key = `physical:${position.binId}`;
      const located = locatedKey === key;
      const action = bin?.online ? activity.get(key) : located ? "find" as const : undefined;
      return { ...position, kind: "physical" as const, label, count: bin ? currentCount(bin) : null,
        online: Boolean(bin?.online), match: matches(label, position.binId, bin?.part_id, position), located, action, movement: movements.get(key) };
    }),
    ...layout.virtualBins.map(position => {
      const part = position.partId ? partById.get(position.partId) : undefined;
      const label = part?.name ?? "Virtual bin";
      return { ...position, kind: "virtual" as const, label, count: part ? position.quantity : null, online: false,
        match: matches(`${label} virtual`, position.binId, position.partId, position),
        located: locatedKey === `virtual:${position.binId}`, action: activity.get(`virtual:${position.binId}`),
        movement: movements.get(`virtual:${position.binId}`) };
    }),
    ...layout.emptyDocks.map(position => ({
      ...position, kind: "empty" as const, label: "Empty dock", count: null, online: false,
      match: matches("Empty dock", position.binId, null, position), located: false
    }))
  ];
  const rackBins = tiles.filter(tile => tile.kind !== "empty" && tile.match)
    .sort((a, b) => a.bay - b.bay || a.shelf - b.shelf || a.offset - b.offset);
  const binSections = [
    {label: "Bins in use", inUse: true, visible: hasBinsInUse},
    {label: "Bins on the rack", inUse: false, visible: smartOnRack + virtualOnRack > 0}
  ].filter(section => section.visible);
  const newestMovement = [...movements.values()].sort((a, b) => b.until - a.until)[0];
  const movedBin = newestMovement && tiles.find(tile => tile.kind === newestMovement.kind && tile.binId === newestMovement.binId);
  const matchesCount = tiles.filter(tile => tile.match).length + unplaced.length;
  const focus = (tile: RackTile) => {
    setCameraFocus(current => ({ tile, serial: (current?.serial ?? 0) + 1 }));
  };
  const open = (tile: RackTile) => {
    if (view === "3D") focus(tile);
    if (tile.kind === "virtual") openVirtual(tile.binId);
    else if (tile.kind === "empty") openDock(tile.binId);
    else openBin(tile.binId);
  };

  async function flash(binId: string, kind: "physical" | "virtual") {
    setFlashingBin(`${kind}:${binId}`);
    try { await flashBin(binId, kind); }
    catch { /* The workspace reports the error. */ }
    finally { setFlashingBin(undefined); }
  }

  async function returnToRack(tile: RackTile) {
    if (tile.kind === "empty") return;
    setFlashingBin(`${tile.kind}:${tile.binId}`);
    try { await run(`${rackBinPath(tile.kind, tile.binId)}/presence`, "POST", { takenOut: false }); }
    catch { /* The workspace reports the error. */ }
    finally { setFlashingBin(undefined); }
  }

  function findOnRack(tile: RackTile) {
    setLocatedBin({ key: `${tile.kind}:${tile.binId}`, until: Date.now() + 12_000 });
    setView("3D");
    focus(tile);
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    stage.current?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: reducedMotion ? "instant" : "smooth" });
    if (tile.kind === "virtual" || (tile.kind === "physical" && tile.online)) void flash(tile.binId, tile.kind);
  }

  return <>
    <div className="community-section-heading">
      <div><h2>Rack view</h2><p>{layout.wall.bays} {layout.wall.bays === 1 ? "bay" : "bays"} · {smartOnRack} smart {smartOnRack === 1 ? "bin" : "bins"} placed{virtualOnRack > 0 && ` · ${virtualOnRack} virtual`}</p></div>
      <div className="community-catalog-actions community-rack-actions">
        <Segmented<"3D" | "Front"> aria-label="Rack angle" options={["3D", "Front"]} value={view} onChange={value => {
          setView(value);
          try { localStorage.setItem("smartwall-rack-view", value); } catch { /* The view still switches without storage. */ }
        }} />
        <Input className="community-search" aria-label="Find a bin" placeholder="Find a component, bin or rack address" allowClear prefix={<Search size={17} />}
        value={search} onChange={event => { setSearch(event.target.value); setLocatedBin(undefined); }} /><Button icon={<Plus size={16} />} onClick={addVirtual}>Add virtual bin</Button></div>
    </div>
    {needle && <p role="status" className="community-muted">{matchesCount} matching {matchesCount === 1 ? "bin" : "bins"}</p>}
    <div className={`community-rack-workspace${inspector ? " has-inspector" : ""}`}>
    <div className="community-rack-stage" ref={stage}>{view === "3D" ? <Rack3D bays={layout.wall.bays} tiles={tiles} onOpen={open} focus={cameraFocus} /> : <div className="community-rack-map">
      {Array.from({length: layout.wall.bays}, (_, index) => {
        const bay = index + 1;
        return <section aria-label={`Bay ${bayName(bay)}`} className="community-bay" key={bay}>
          <h3>Bay {bayName(bay)}</h3>
          <div className="community-shelves">
            {shelfNumbers.map(shelf => <div className="community-shelf" aria-label={`Shelf ${shelf}`} key={shelf}>
              <span className="community-shelf-label">{String(shelf).padStart(2, "0")}</span>
              {tiles.filter(tile => tile.bay === bay && tile.shelf === shelf).map(tile => {
                const address = rackAddress(tile);
                const { label, count } = tile;
                const offline = tile.kind === "physical" && !tile.online;
                const empty = tile.kind === "empty" || tile.takenOut;
                return <button type="button" key={`${tile.kind}-${tile.binId}`} data-rack-action={tile.takenOut ? undefined : tile.action} data-rack-kind={tile.kind}
                  data-empty-dock={empty || undefined}
                  data-rack-target={address} aria-current={tile.located || undefined}
                  className={`community-bin ${tile.kind === "virtual" ? "community-bin-virtual" : ""} ${offline ? "community-bin-offline" : ""} ${tile.match ? "" : "community-bin-muted"}`}
                  style={{ "--bin-colour": tile.colour, left: pct(endClearance + tile.offset),
                    width: pct(empty ? binSizes[tile.size].dock : binSizes[tile.size].body) } as CSSProperties}
                  onClick={() => open(tile)} title={`${label} · ${address}${offline ? " · Offline" : ""}`}
                  aria-label={`${label}, ${address}${tile.takenOut ? ", in use" : ""}`}>
                  {!empty && (tile.action ? <span className="community-bin-led community-bin-activity-led" aria-hidden="true" /> :
                    tile.kind === "physical" && <span className={`community-bin-led ${tile.online ? "is-online" : ""}`} aria-hidden="true" />)}
                  <span className="community-bin-label">
                    <strong>{tile.takenOut ? "In use" : empty ? "Empty dock" : offline ? "Offline" : count ?? (tile.kind === "virtual" ? "Virtual" : "—")}</strong>
                    {!empty && <small>{tile.kind === "virtual" && count === null ? address : label}</small>}
                  </span>
                  {!empty && tile.movement && <span key={tile.movement.id} className="community-front-movement" data-movement={tile.movement.action} aria-hidden="true">
                    {tile.movement.action === "pick" ? "−" : "+"}{tile.movement.quantity}
                  </span>}
                </button>;
              })}
            </div>)}
          </div>
        </section>;
      })}
    </div>}</div>
    {inspector}
    </div>
    <div className="community-rack-legend" aria-label="Rack light colours">
      <span data-rack-action="find"><i />Find</span>
      <span data-rack-action="pick"><i />Pick</span>
      <span data-rack-action="restock"><i />Restock</span>
      {newestMovement && movedBin && <span className="community-movement-summary" role="status">
        {rackAddress(movedBin)} · {newestMovement.quantity} {newestMovement.action === "pick" ? "picked" : "added"}
      </span>}
    </div>
    {binSections.map(({label, inUse}) => {
      const rows = rackBins.filter(tile => Boolean(tile.takenOut) === inUse);
      return <section key={label} aria-label={label} className="community-bin-list">
        <h2>{label}</h2>
        {rows.length ? <ul className="community-bin-rows" role="list">{rows.map(tile => {
          const address = rackAddress(tile);
          const virtual = tile.kind === "virtual";
          const size = binSizes[tile.size];
          const busy = flashingBin === `${tile.kind}:${tile.binId}`;
          return <li key={`${tile.kind}-${tile.binId}`} className="community-bin-row">
            <span><strong>{tile.label}</strong><small>{address} · {size.label} · {size.body} mm</small></span>
            <Tag color={virtual ? "geekblue" : tile.online ? "green" : undefined}>
              {virtual ? "Virtual bin" : tile.online ? "Online" : "Offline"}
            </Tag>
            <span className="community-bin-count">
              {tile.count === null ? virtual ? "No component assigned" : "Count unavailable" :
                `${tile.count} ${virtual ? "simulated " : ""}${tile.count === 1 ? "piece" : "pieces"}`}
            </span>
            {inUse ? <Button type="primary" aria-label={`Return bin ${address} to rack`} loading={busy}
              disabled={!!flashingBin && !busy} onClick={() => void returnToRack(tile)}>Return to rack</Button> :
              <Button type="primary" icon={<Lightbulb size={15} />} aria-label={`Find bin ${address}`}
                title={!virtual && !tile.online ? "Show rack position (smart bin offline)" : undefined}
                disabled={!!flashingBin && !busy} loading={busy} onClick={() => findOnRack(tile)}>Find bin</Button>}
            <Button aria-label={`Open bin ${address}`} onClick={() => open(tile)}>Open bin</Button>
          </li>;
        })}</ul> : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No bins match this search." />}
      </section>;
    })}
    <section aria-label="Unplaced smart bins" className="community-bin-list">
      <h2>Unplaced smart bins</h2>
      {unplaced.length ? <ul className="community-bin-rows" role="list">{unplaced.map(bin => <li key={bin.bin_id} className="community-bin-row">
        <span><strong>{bin.part_name ?? bin.bin_id}</strong><small>{bin.part_name ? bin.bin_id : "No component assigned"}</small></span>
        <Tag color={bin.online ? "green" : undefined}>{bin.online ? "Online" : "Offline"}</Tag>
        <Button icon={<Lightbulb size={15} />} aria-label={`Find bin ${bin.bin_id}`}
          disabled={!bin.online || (!!flashingBin && flashingBin !== `physical:${bin.bin_id}`)}
          loading={flashingBin === `physical:${bin.bin_id}`} onClick={() => void flash(bin.bin_id, "physical")}>Find bin</Button>
        <Button icon={<Plus size={15} />} onClick={() => openBin(bin.bin_id)}>Place on rack</Button>
      </li>)}</ul> : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={needle ? "No unplaced bins match this search" : "New smart bins will appear here when they connect."} />}
    </section>
  </>;
}
