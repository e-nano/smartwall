import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, App as AntApp, Button, ConfigProvider, Modal, Popconfirm, Space, Spin, Tag } from "antd";
import { Box, Boxes, Lightbulb, Package, Radio, ScanLine, Settings as SettingsIcon, ShoppingCart, X } from "lucide-react";
import { LocalAccountBoundary, LocalAccountMenu } from "./components/LocalAccount";
import { api, jsonRequest } from "./api";
import { rackAddress } from "../../shared/smart-rack.js";
import { Components } from "./community/Components";
import { Contents } from "./community/Contents";
import { GoodsInView } from "./community/GoodsIn";
import { PlacementForm, Rack, RackBinActions, VirtualPlacement } from "./community/Rack";
import { VirtualContents } from "./community/VirtualContents";
import { VirtualBinLink } from "./community/VirtualBinLink";
import { useScannerInput } from "./useScannerInput";
import { Setup } from "./community/Setup";
import { Settings } from "./community/Settings";
import { StockOrders } from "./community/StockOrders";
import { currentCount, errorMessage, idPath, state, type RackAction, type Run, type WallState } from "./community/model";
import "./community/community.css";

const views = [
  { key: "goods-in", label: "Goods in", icon: ScanLine },
  { key: "wall", label: "Live Wall", icon: Boxes },
  { key: "stock", label: "Stock", icon: Package },
  { key: "components", label: "Components", icon: Box },
  { key: "orders", label: "Orders", icon: ShoppingCart, X },
  { key: "settings", label: "Settings", icon: SettingsIcon }
] as const;
type View = typeof views[number]["key"];

function Workspace() {
  const { message } = AntApp.useApp();
  const [data, setData] = useState<WallState>();
  const [error, setError] = useState("");
  const [view, setView] = useState<View>("wall");
  const [showSetup, setShowSetup] = useState(false);
  const [binId, setBinId] = useState<string>();
  const [virtualId, setVirtualId] = useState<string>();
  const [dockId, setDockId] = useState<string>();
  const [creatingVirtual, setCreatingVirtual] = useState(false);
  const [incomingScan, setIncomingScan] = useState<{ raw: string; id: number } | null>(null);
  const scannerSequence = useRef(0);
  const openScan = useCallback((raw: string) => {
    setIncomingScan({raw, id: ++scannerSequence.current});
    setBinId(undefined);
    setVirtualId(undefined);
    setDockId(undefined);
    setView("goods-in");
  }, []);
  const scanHandled = useCallback((id: number) => {
    setIncomingScan(current => current?.id === id ? null : current);
  }, []);
  useScannerInput(openScan, !!data?.layout.wall.setupComplete && !showSetup);
  const [lighting, setLighting] = useState(false);
  const [orderQuantities, setOrderQuantities] = useState<Record<string, number>>({});
  const refreshNumber = useRef(0);
  const appliedRefresh = useRef(0);

  const refresh = useCallback(async () => {
    const number = ++refreshNumber.current;
    try {
      const next = await state();
      if (number > appliedRefresh.current) {
        appliedRefresh.current = number;
        setData(next);
      }
    } catch (failure) {
      if (number >= appliedRefresh.current) setError(errorMessage(failure));
    }
  }, []);

  useEffect(() => {
    void refresh();
    const source = new EventSource("/api/stream");
    let pending: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      if (pending) return;
      pending = setTimeout(() => { pending = undefined; void refresh(); }, 200);
    };
    for (const event of ["status", "telemetry", "broker", "command", "acks", "parts", "community", "goods-in", "firmware", "ota"]) source.addEventListener(event, schedule);
    const timer = setInterval(schedule, 7_000);
    return () => { clearInterval(timer); clearTimeout(pending); source.close(); };
  }, [refresh]);

  const run: Run = async (path, method = "POST", input) => {
    setError("");
    try { await api(path, jsonRequest(method, input)); await refresh(); }
    catch (failure) {
      setError(errorMessage(failure));
      void message.error(errorMessage(failure));
      throw failure;
    }
  };

  if (!data) return <main className="community-loading">{error
    ? <><Alert type="error" title={error} /><Button onClick={() => void refresh()}>Try again</Button></>
    : <Spin size="large" aria-label="Loading your wall" />}</main>;

  if (showSetup || !data.layout.wall.setupComplete) return <Setup data={data} run={run} refresh={refresh} error={error}
    finish={async () => { await run("/api/community/setup/finish"); setShowSetup(false); setView("wall"); }} />;

  const { dashboard, layout } = data;
  const selected = dashboard.bins.find(bin => bin.bin_id === binId);
  const placement = layout.positions.find(position => position.binId === binId);
  const virtual = layout.virtualBins.find(position => position.binId === virtualId);
  const dock = layout.emptyDocks.find(position => position.binId === dockId);
  const count = selected ? currentCount(selected) : null;
  const startGuide = async (targetId: string, action: RackAction) => {
    setLighting(true);
    try {
      await run(`/api/bins/${idPath(targetId)}/find`, "POST", {active: true, action, timeoutSeconds: 60});
      void message.success(action === "find" ? "Find light sent" : "Guidance sent to bin");
    } catch { /* Reported by run. */ }
    finally { setLighting(false); }
  };
  const activeView = views.find(item => item.key === view)!;
  const closeBin = () => { setBinId(undefined); setVirtualId(undefined); setDockId(undefined); };
  const inspector = (virtual || selected || dock) && <aside className="community-rack-inspector" aria-label="Bin details">
    <header>
      <div>
        <p className="community-muted">{virtual ? "Virtual bin" : selected ? "Smart bin" : "Empty dock"}</p>
        <h2>{virtual ? rackAddress(virtual) : selected ? selected.part_name ?? selected.bin_id : dock && rackAddress(dock)}</h2>
      </div>
      <Button type="text" icon={<X size={18} />} aria-label="Close bin details" onClick={closeBin} />
    </header>
    {virtual && <div className="community-bin-detail" key={virtual.binId}>
      <VirtualContents bin={virtual} parts={dashboard.parts} run={run}
        openComponents={() => { closeBin(); setView("components"); }} />
      <details>
        <summary>Rack position</summary>
        <div className="community-inspector-section">
          <RackBinActions position={virtual} kind="virtual" run={run} onRemoved={closeBin} />
          {!virtual.takenOut && <VirtualPlacement existing={virtual} layout={layout} run={run} />}
        </div>
      </details>
      {!virtual.takenOut && <details><summary>Link smart bin</summary>
        <VirtualBinLink position={virtual} kind="virtual" data={data} run={run} onLinked={linked => {
          closeBin(); setBinId(linked);
        }} />
      </details>}
    </div>}
    {dock && <div className="community-bin-detail" key={dock.binId}>
      <VirtualBinLink position={dock} kind="empty" data={data} run={run} onLinked={linked => {
        closeBin(); setBinId(linked);
      }} />
      <Space wrap>
        <Button onClick={async () => {
          try {
            await run(`/api/community/empty-docks/${idPath(dock.binId)}/virtual`);
            closeBin();
          } catch { /* Reported by the wall. */ }
        }}>Add virtual bin here</Button>
        <Popconfirm title="Remove this empty dock?" onConfirm={async () => {
          try { await run(`/api/community/empty-docks/${idPath(dock.binId)}`, "DELETE"); closeBin(); }
          catch { /* Reported by the wall. */ }
        }}><Button danger>Remove dock</Button></Popconfirm>
      </Space>
    </div>}
    {selected && <div className="community-bin-detail" key={selected.bin_id}>
      <div className="community-bin-status">
        <div><span className="community-muted">Live count</span><strong aria-live="polite">{count ?? "—"}</strong></div>
        <div><Tag color={selected.online ? "green" : undefined}>{selected.online ? "Online" : "Offline"}</Tag><p>{selected.bin_id}</p></div>
      </div>
      <Space wrap>
        <Button icon={<Lightbulb size={16} />} disabled={!selected.online} loading={lighting}
          onClick={() => void startGuide(selected.bin_id, "find")}>Flash light</Button>
        <Button disabled={!selected.online || !selected.part_id || lighting}
          onClick={() => void startGuide(selected.bin_id, "pick")}>Guide pick</Button>
        <Button disabled={!selected.online || !selected.part_id || lighting}
          onClick={() => void startGuide(selected.bin_id, "restock")}>Guide restock</Button>
      </Space>
      <details open={!placement}>
        <summary>Rack position {placement && <Tag>{rackAddress(placement)}</Tag>}</summary>
        <div className="community-inspector-section">
          {placement && <RackBinActions position={placement} kind="physical" run={run} onRemoved={closeBin} />}
          {!placement?.takenOut && <PlacementForm bin={selected} layout={layout} run={run} />}
        </div>
      </details>
      <details open={!selected.part_id}>
        <summary>Bin contents</summary>
        <div className="community-inspector-section">
          <Contents bin={selected} parts={dashboard.parts} aiEnabled={data.assistant.configured} onAssigned={refresh} />
        </div>
      </details>
    </div>}
  </aside>;
  return <div className="community-app">
    <aside className="community-side">
      <div className="community-brand"><span className="community-mark"><Radio size={22} /></span><strong>e-wall</strong></div>
      <nav aria-label="Main navigation">
        {views.map(({ key, label, icon: Icon }) => <button key={key} type="button" aria-current={view === key ? "page" : undefined}
          onClick={() => { setView(key); setError(""); }}><Icon size={19} /><span>{label}</span></button>)}
      </nav>
      <a className="community-side-footer" href="https://e-nano.io" target="_blank" rel="noopener noreferrer">
        <img src="/assets/e-nano-logo.svg" alt="e-nano Robotics" width={128} height={32} />
        <span>by E-Nano</span>
      </a>
    </aside>
    <main className="community-main">
      <header className="community-header">
        <div><p>{layout.wall.name}</p><h1>{activeView.label}</h1></div>
        <div className="community-header-actions">
          <span className="community-connection"><i className={dashboard.mqtt.connected ? "is-online" : ""} />{dashboard.summary.online_bins} online / {dashboard.summary.total_bins} bins</span>
          <LocalAccountMenu />
        </div>
      </header>
      <div className="community-content">
        {error && <Alert type="error" title={error} showIcon closable onClose={() => setError("")} />}
        {view === "goods-in" && <GoodsInView bins={dashboard.bins} parts={dashboard.parts} layout={layout} onRefresh={refresh}
          incomingScan={incomingScan} onScanHandled={scanHandled} />}
        {view === "wall" && <Rack layout={layout} bins={dashboard.bins} parts={dashboard.parts} openBin={id => { closeBin(); setBinId(id); }} openVirtual={id => { closeBin(); setVirtualId(id); }}
          openDock={id => { closeBin(); setDockId(id); }} inspector={inspector}
          addVirtual={() => setCreatingVirtual(true)} run={run} flashBin={(id, kind) =>
            kind === "virtual" ? run(`/api/community/virtual-bins/${idPath(id)}/find`) : startGuide(id, "find")} />}
        {(view === "stock" || view === "orders") && <StockOrders key={view} data={data} orders={view === "orders"} run={run} quantities={orderQuantities} setQuantities={setOrderQuantities} />}
        {view === "components" && <Components parts={dashboard.parts} bins={dashboard.bins} layout={layout} run={run} onAssigned={refresh} />}
        {view === "settings" && <Settings data={data} run={run} openSetup={() => setShowSetup(true)} />}
      </div>
    </main>
    <Modal title="Add virtual bin" open={creatingVirtual} onCancel={() => setCreatingVirtual(false)} footer={null} destroyOnHidden>
      <VirtualPlacement layout={layout} run={run} onDone={() => setCreatingVirtual(false)} />
    </Modal>

  </div>;
}

export function App() {
  return <ConfigProvider theme={{token: { colorPrimary: "#2458d6", borderRadius: 8, fontFamily: "Inter, system-ui, sans-serif" }}}>
    <AntApp><LocalAccountBoundary><Workspace /></LocalAccountBoundary></AntApp>
  </ConfigProvider>;
}
