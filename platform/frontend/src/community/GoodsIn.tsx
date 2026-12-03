import { useEffect, useRef, useState } from "react";
import { ResponsiveTable } from "./ResponsiveTable";
import { Alert, Button, Card, Checkbox, Flex, Input, InputNumber, Modal, Select, Space, Tag, Typography, App } from "antd";
import type { InputRef } from "antd";
import { ScanLine } from "lucide-react";
import { api, jsonRequest } from "../api";
import type { Bin, Part } from "../types";
import { rackAddress } from "../../../shared/smart-rack.js";
import type { Layout } from "./model";
const { Text } = Typography;
type Receipt = {
  intake_id: string; part_name: string; bin_id: string; state: string; started_at: string;
  quantity_added?: number; estimated_added?: number; message?: string; virtual?: true; rack_address?: string;
};
type Resolution =
  | { status: "resolved"; component: Pick<Part, "part_id" | "name" | "weight_calibrated">; created?: boolean; parsed?: ScanDetails }
  | { status: "rejected" | "conflict" | "confirmation_required" | "mapping_required"; message?: string; parsed?: ScanDetails };
type ScanDetails = { name?: string; description?: string; supplier?: string; partNumber?: string };
function intakeRequestKey() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 15) | 64; bytes[8] = (bytes[8]! & 63) | 128;
  const hex = Array.from(bytes, value => value.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
}
type Destination = { kind: "physical" | "virtual"; id: string; key: string; empty: boolean; assigned: boolean; label: string };
const activeIntakeStates = new Set(["preparing", "awaiting_fill", "awaiting_confirmation", "confirming"]);

function destinations(component: Extract<Resolution, { status: "resolved" }>["component"], bins: Bin[], layout: Layout, receipts: Receipt[]) {
  const activeBins = new Set(receipts.filter(receipt => !receipt.virtual && activeIntakeStates.has(receipt.state)).map(receipt => receipt.bin_id));
  const positions = new Map(layout.positions.map(position => [position.binId, position]));
  const options: Destination[] = [];
  for (const bin of bins) {
    const position = positions.get(bin.bin_id);
    if (position?.takenOut || !bin.online || !bin.last_seen || Date.now() - Date.parse(bin.last_seen) > 45000 ||
      !bin.measurement_stable || bin.net_weight_grams === null || activeBins.has(bin.bin_id) ||
      (bin.part_id && bin.part_id !== component.part_id)) continue;
    const tared = Math.abs(bin.net_weight_grams) <= 0.2;
    if (!tared && (!component.weight_calibrated || !bin.part_id)) continue;
    const empty = tared && (bin.estimated_quantity ?? 0) === 0;
    const address = position && rackAddress(position);
    options.push({
      kind: "physical", id: bin.bin_id, key: `physical:${bin.bin_id}`, empty, assigned: Boolean(bin.part_id),
      label: `Smart · ${address ? `${address} · ` : ""}${bin.bin_id} · ${empty ? "Empty" : bin.part_name ?? "Unassigned"}`
    });
  }
  for (const bin of layout.virtualBins) {
    if (bin.takenOut || (bin.partId && bin.partId !== component.part_id) || bin.quantity >= 1_000_000) continue;
    options.push({
      kind: "virtual", id: bin.binId, key: `virtual:${bin.binId}`, empty: bin.quantity === 0, assigned: Boolean(bin.partId),
      label: `Virtual · ${rackAddress(bin)} · ${bin.quantity === 0 ? "Empty" : `${bin.quantity} pcs`}`
    });
  }
  return options.sort((a, b) => Number(b.empty) - Number(a.empty));
}

export function GoodsInView({ bins, parts, layout, onRefresh, incomingScan, onScanHandled }: {
  bins: Bin[]; parts: Part[]; layout: Layout; onRefresh: () => Promise<void>;
  incomingScan: { raw: string; id: number } | null; onScanHandled: (id: number) => void;
}) {
  const { message } = App.useApp();
  const input = useRef<InputRef>(null);
  const scanRaw = useRef<string | null>(null);
  const requestKey = useRef(intakeRequestKey());
  const [raw, setRaw] = useState("");
  const [manualPart, setManualPart] = useState<string | null>(null);
  const [result, setResult] = useState<Resolution | null>(null);
  const [receipts, setReceipts] = useState<Receipt[]>([]);
  const [busy, setBusy] = useState(false);
  const [component, setComponent] = useState("");
  const [name, setName] = useState("");
  const [verified, setVerified] = useState(false);
  const [remap, setRemap] = useState(false);
  const [reason, setReason] = useState("");
  const [selectedKey, setSelectedKey] = useState<string>();
  const [virtualQuantity, setVirtualQuantity] = useState<number | null>(null);
  const [readyBin, setReadyBin] = useState("");
  const [confirmId, setConfirmId] = useState("");
  const [count, setCount] = useState<number | null>(null);
  const mounted = useRef(true);
  const actionBusy = useRef(false);
  const handledScan = useRef<number | null>(null);
  const inputScanTimer = useRef<number | undefined>(undefined);
  const refresh = async () => { const next = await api<{intakes: Receipt[]}>("/api/goods-in"); if (mounted.current) setReceipts(next.intakes); };
  useEffect(() => {
    mounted.current = true; input.current?.focus();
    void refresh().catch(error => message.error(error.message));
    const interval = window.setInterval(() => void refresh().catch(() => {}), 3000);
    return () => { mounted.current = false; window.clearInterval(interval); window.clearTimeout(inputScanTimer.current); };
  }, []);
  const run = async (fn: () => Promise<void>) => {
    if (actionBusy.current) return;
    actionBusy.current = true;
    setBusy(true);
    try { await fn(); await refresh(); await onRefresh(); }
    catch (error) { message.error(error instanceof Error ? error.message : "Goods-in action failed"); }
    finally { actionBusy.current = false; if (mounted.current) setBusy(false); }
  };
  const resolve = (scannedRaw: string, automatic = false) => void run(async () => {
    if (!scannedRaw.trim()) return;
    window.clearTimeout(inputScanTimer.current);
    scanRaw.current = scannedRaw; setManualPart(null); setRaw(scannedRaw); setResult(null); setReadyBin("");
    const next = await api<Resolution>("/api/goods-in/resolve", jsonRequest("POST", { raw: scannedRaw }));
    if (!mounted.current) return;
    setResult(next); setComponent(""); setName(next.parsed?.name ?? ""); setVerified(false); setRemap(false); setReason(""); resetDestination();
    if (automatic && next.status === "resolved") {
      const recommended = destinations(next.component, bins, layout, receipts)[0];
      const assigned = bins.filter(bin => bin.online && bin.part_id === next.component.part_id);
      // Automatic scans can activate a uniquely assigned device when it is also the recommendation.
      if (recommended?.kind === "physical" && recommended.assigned && assigned.length === 1) {
        setSelectedKey(recommended.key);
        const intake = await api<Receipt>("/api/goods-in/intakes", jsonRequest("POST", {
          raw: scannedRaw, partId: next.component.part_id, binId: recommended.id, requestKey: requestKey.current
        }));
        if (intake.state === "failed") throw new Error(intake.message);
        setReadyBin(recommended.id);
        message.success(`Mapped product: ${next.component.name}. ${recommended.id} is ready for restocking.`);
      } else message.info(`Mapped product: ${next.component.name}. Select a bin to restock.`);
    }
    if (mounted.current) input.current?.select();
  });
  const scan = () => resolve(input.current?.input?.value ?? raw, true);
  useEffect(() => {
    if (!incomingScan || actionBusy.current || handledScan.current === incomingScan.id) return;
    handledScan.current = incomingScan.id; onScanHandled(incomingScan.id);
    resolve(incomingScan.raw, true);
  }, [incomingScan, busy]);
  const resolved = result?.status === "resolved" ? result : null;
  const available = resolved ? destinations(resolved.component, bins, layout, receipts) : [];
  const recommended = available[0];
  const selected = selectedKey ? available.find(bin => bin.key === selectedKey) : recommended;
  const changeDestination = (key: string) => {
    setSelectedKey(key);
    setVirtualQuantity(null);
    requestKey.current = intakeRequestKey();
  };
  const resetDestination = () => {
    setSelectedKey(undefined);
    setVirtualQuantity(null);
    requestKey.current = intakeRequestKey();
  };
  const nextScan = () => {
    scanRaw.current = null;
    setManualPart(null);
    setResult(null);
    setRaw("");
    setReadyBin("");
    resetDestination();
    input.current?.focus();
  };
  const choosePart = (id: string) => {
    const part = parts.find(item => item.part_id === id);
    if (!part) return;
    window.clearTimeout(inputScanTimer.current);
    scanRaw.current = null;
    setManualPart(id);
    setRaw("");
    setReadyBin("");
    resetDestination();
    setResult({ status: "resolved", component: part });
  };
  function startReceipt() {
    if (!resolved || !selected) return;
    const virtual = selected.kind === "virtual";
    if (virtual && !virtualQuantity) return;
    setSelectedKey(selected.key);
    void run(async () => {
      const intake = await api<Receipt>(virtual ? "/api/goods-in/virtual-intakes" : "/api/goods-in/intakes", jsonRequest("POST", {
        raw: scanRaw.current, partId: resolved.component.part_id, binId: selected.id, requestKey: requestKey.current,
        ...(virtual ? { quantity: virtualQuantity } : {})
      }));
      if (intake.state === "failed") { requestKey.current = intakeRequestKey(); throw new Error(intake.message); }
      message.success(virtual ? `Received ${intake.quantity_added} simulated pieces into ${intake.rack_address}.` :
        "Bin is ready. Add the contents when its light flashes green.");
      nextScan();
    });
  }
  return <Flex vertical gap={20}>
    <Card title="Receive stock">
      <Text type="secondary">Scan a product label or choose a component to receive stock into a smart or virtual bin.</Text>
      <Flex gap={10} wrap style={{ marginTop: 12 }}>
        <Input ref={input} className="community-goods-scan" data-goods-in-scan="true" prefix={<ScanLine size={20} />} aria-label="Scan product barcode or QR code" placeholder="Scan barcode / QR, or paste a product code" size="large"
          value={raw} maxLength={2048} disabled={busy} onChange={event => {
            const value = event.target.value; setRaw(value); setManualPart(null);
            if (value !== scanRaw.current) setResult(null);
            window.clearTimeout(inputScanTimer.current);
            if (value.trim()) inputScanTimer.current = window.setTimeout(() => {
              if (mounted.current && !actionBusy.current) resolve(value, true);
            }, 700);
          }} onPressEnter={event => { event.preventDefault(); scan(); }} onKeyDown={event => {
            const value = input.current?.input?.value ?? raw;
            if (event.key === "Tab" && value.trim() && value !== scanRaw.current) { event.preventDefault(); scan(); }
          }} />
        <Button type="primary" size="large" loading={busy} onClick={scan}>Resolve scan</Button>
      </Flex>
      <Select aria-label="Choose a component to receive" placeholder="Choose a component without scanning" value={manualPart}
        style={{ width: "min(100%, 420px)", marginTop: 12 }} disabled={busy} showSearch optionFilterProp="label" onChange={choosePart}
        options={parts.map(part => ({value: part.part_id, label: part.name}))} />
    </Card>
    {result && <Card>
      {result.status === "rejected" ? <Alert type="warning" showIcon message={result.message} /> : result.status === "resolved" ? <Flex vertical gap={16}>
        <Alert type="success" showIcon title={`${result.created ? "Created" : "Found"}: ${result.component.name}`}
          description={readyBin ? `${readyBin} is ready. Add stock when its light flashes green${result.component.weight_calibrated ? " and check the receipt below." : ", then confirm the piece count below to teach the scale its unit weight."}` : undefined} />
        {!readyBin && <>
          <Select size="large" aria-label="Select goods-in bin" value={selected?.key} placeholder="Choose a smart or virtual bin"
            disabled={busy || available.length === 0} onChange={changeDestination}
            options={available.map(bin => ({
              value: bin.key, label: `${bin.key === recommended?.key ? "Recommended · " : ""}${bin.label}`
            }))} />
          {!available.length && <Text type="warning">No suitable bins. Add a virtual bin on Live Wall or check that a smart bin is online and ready.</Text>}
          {Boolean(selectedKey) && !selected && available.length > 0 && <Text type="warning">The selected bin is unavailable. Choose another bin.</Text>}
          {selected?.kind === "virtual" && <Flex vertical gap={6}>
            <Text type="secondary">This receipt updates the simulated count on Live Wall.</Text>
            <label htmlFor="community-virtual-quantity">Pieces to receive</label>
            <InputNumber id="community-virtual-quantity" min={1} max={1_000_000} precision={0} disabled={busy}
              value={virtualQuantity} onChange={value => { setVirtualQuantity(value); requestKey.current = intakeRequestKey(); }} />
          </Flex>}
          {selected?.kind === "physical" && <Text type="secondary">{!result.component.weight_calibrated || !selected.assigned ?
            "Start with an empty, tared bin. For an uncalibrated component, confirm the piece count after filling to teach the scale its unit weight." :
            "Add the contents when the bin flashes green. Stable quantity increases are recorded automatically."}</Text>}
        </>}
        <Space wrap>
          {!readyBin && <Button type="primary" loading={busy} disabled={!selected || (selected.kind === "virtual" && !virtualQuantity)}
            onClick={startReceipt}>{selected?.kind === "virtual" ? "Receive into virtual bin" : "Start guided restock"}</Button>}
          <Button disabled={busy} onClick={nextScan}>{readyBin ? "Receive another component" : "Start over"}</Button>
          {scanRaw.current && !readyBin && <Button disabled={busy} onClick={() => {
            resetDestination();
            setResult({ status: "conflict", parsed: result.parsed, message: "Explicitly correct this product mapping" });
            setComponent(result.component.part_id); setVerified(false); setRemap(false); setReason("");
          }}>Correct mapping</Button>}
        </Space>
      </Flex> : <Flex vertical gap={16}>
        <Alert type={result.status === "conflict" ? "error" : "info"} showIcon message={result.status === "conflict" ? result.message ?? "Conflicting code detected — please correct the mapping" : "New code detected — please map this product"}
          description="Choose an existing component or create one. This product identifier will be remembered for future scans." />
        {result.parsed?.supplier && <Text>Supplier: {result.parsed.supplier} · Product code: {result.parsed.partNumber ?? "Not identified"}</Text>}
        <Select aria-label="Match scanned product" size="large" value={component || undefined} onChange={setComponent} placeholder="Choose existing component, or create new"
          options={[...(result.status === "conflict" ? [] : [{ value: "new", label: "Create a new component" }]), ...parts.map(part => ({ value: part.part_id, label: `${part.name} · ${part.part_id}` }))]} showSearch optionFilterProp="label" />
        {component === "new" && <Input aria-label="New component name" placeholder="Component name" maxLength={100} value={name} onChange={event => setName(event.target.value)} />}
        <Checkbox checked={verified} onChange={event => setVerified(event.target.checked)}>I verified this identifies the product, rather than a shipment or tracking label.</Checkbox>
        {result.status === "conflict" && <><Checkbox checked={remap} onChange={event => setRemap(event.target.checked)}>Explicitly remap the conflicting identifiers to this component</Checkbox><Input aria-label="Reason for identifier remapping" placeholder="Reason for remapping" value={reason} maxLength={240} onChange={event => setReason(event.target.value)} /></>}
        <Button type="primary" loading={busy} disabled={!verified || !component || (component === "new" && !name.trim()) || (result.status === "conflict" && (!remap || !reason.trim()))}
          onClick={() => void run(async () => {
            setResult(await api<Resolution>("/api/goods-in/map", jsonRequest("POST", { raw: scanRaw.current, ...(component !== "new" ? { partId: component } : { name, description: result.parsed?.description ?? "" }), productVerified: verified, remap, reason })));
          })}>Save product mapping</Button>
      </Flex>}
    </Card>}
    <Card title="Recent goods-in receipts" className="community-goods-receipts">
      <ResponsiveTable<Receipt> label="Goods-in receipts table" rowKey="intake_id" dataSource={receipts} pagination={{ pageSize: 10 }} columns={[
        { title: "Component / bin", render: (_, row: Receipt) => <><Text strong>{row.part_name}</Text><div>{row.virtual ? row.rack_address : row.bin_id}{row.virtual && <> <Tag color="geekblue">Virtual</Tag></>}</div></> },
        { title: "Status", render: (_, row: Receipt) => <Tag color={row.state === "completed" ? "green" : row.state === "failed" || row.state === "timed_out" ? "red" : "blue"}>{row.state.replaceAll("_", " ")}</Tag> },
        { title: "Added", render: (_, row: Receipt) => row.quantity_added ?? row.estimated_added ?? "Count required" },
        { title: "Started", render: (_, row: Receipt) => new Date(row.started_at).toLocaleString() },
        { title: "Action", width: "26%", render: (_, row: Receipt) => <Space wrap>{row.state === "awaiting_confirmation" && <Button onClick={() => { setConfirmId(row.intake_id); setCount(row.estimated_added ?? null); }}>Confirm count</Button>}
          {["awaiting_fill", "awaiting_confirmation"].includes(row.state) && <Button disabled={busy} onClick={() => void run(async () => { await api(`/api/goods-in/intakes/${row.intake_id}/cancel`, jsonRequest("POST", {})); })}>Cancel</Button>}{row.message && <Text type="danger">{row.message}</Text>}</Space> }
      ]} />
    </Card>
    <Modal title="Confirm pieces added" open={Boolean(confirmId)} onCancel={() => setConfirmId("")} confirmLoading={busy} okButtonProps={{ disabled: !count || count <= 0 }} onOk={() => void run(async () => {
      await api(`/api/goods-in/intakes/${confirmId}/confirm`, jsonRequest("POST", { count })); setConfirmId(""); message.success("Receipt confirmed and stock recorded.");
    })}>
      <Text>Enter the number of pieces you added. For a first fill, this learns their actual unit weight from the stable scale measurement.</Text>
      <InputNumber aria-label="Pieces added" min={1} max={10000000} precision={0} value={count} onChange={setCount} style={{ width: "100%", marginTop: 20 }} />
    </Modal>
  </Flex>;
}
