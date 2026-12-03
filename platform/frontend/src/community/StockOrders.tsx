import { useState, type Dispatch, type SetStateAction } from "react";
import { ResponsiveTable } from "./ResponsiveTable";
import { Button, Empty, Form, Input, InputNumber, Modal, Tag } from "antd";
import { Download, Search } from "lucide-react";
import { componentCategoryPath } from "../categoryPaths";
import type { Part } from "../types";
import { binLocation, currentCount, idPath, virtualBinsByPart, type Run, type WallState } from "./model";

type Row = {
  part: Part; count: number | null; threshold: number; target: number; suggested: number; locations: string[];
  virtualLocations: string[]; simulatedCount: number;
};
function inventory(state: WallState): Row[] {
  const { parts, bins } = state.dashboard;
  const locations = new Map(state.layout.positions.map(position => [position.binId, binLocation(position)]));
  const virtualAssignments = virtualBinsByPart(state.layout.virtualBins);
  const policies = new Map(state.layout.policies.map(policy => [policy.partId, policy]));
  return parts.map(part => {
    const assigned = bins.filter(bin => bin.part_id === part.part_id);
    const counts = assigned.map(currentCount);
    // A missing count in any of the part’s bins makes the aggregate unknown.
    const count = !counts.length || counts.some(value => value === null) ? null : counts.reduce<number>((sum, value) => sum + (value ?? 0), 0);
    const policy = policies.get(part.part_id) ?? { threshold: part.reorder_level, target: 0 };
    const suggested = count !== null && policy.target > 0 && count <= policy.threshold ? Math.max(0, policy.target - count) : 0;
    const virtual = virtualAssignments.get(part.part_id) ?? [];
    return {
      part, count, ...policy, suggested, locations: assigned.map(bin => locations.get(bin.bin_id) ?? bin.bin_id),
      virtualLocations: virtual.map(binLocation), simulatedCount: virtual.reduce((sum, bin) => sum + bin.quantity, 0)
    };
  });
}

function csvCell(value: string | number) {
  const text = String(value);
  const safe = typeof value === "string" && /^[\s]*[=+\-@]/.test(text) ? "'" + text : text;
  return '"' + safe.replaceAll('"', '""') + '"';
}

type OrderQuantities = Record<string, number>;
export function StockOrders({ data, orders, run, quantities, setQuantities }: {
  data: WallState; orders: boolean; run: Run; quantities: OrderQuantities; setQuantities: Dispatch<SetStateAction<OrderQuantities>>;
}) {
  const [search, setSearch] = useState("");
  const [edit, setEdit] = useState<Row>();
  const [busy, setBusy] = useState(false);
  const rows = inventory(data);
  const orderRows = rows.filter(row => row.suggested > 0 || (quantities[row.part.part_id] ?? 0) > 0);
  const quantity = (row: Row) => quantities[row.part.part_id] ?? row.suggested;
  const needle = search.trim().toLowerCase();
  const shown = (orders ? orderRows : rows).filter(row =>
    [row.part.name, ...componentCategoryPath(row.part), ...row.locations, ...(orders ? [] : row.virtualLocations)].some(value => value.toLowerCase().includes(needle)));
  const ready = orderRows.filter(row => quantity(row) > 0);

  function download() {
    const csv = [["Component", "Quantity"], ...ready.map(row => [row.part.name, quantity(row)])]
      .map(line => line.map(csvCell).join(",")).join("\r\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url; link.download = "smartwall-order.csv"; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return <>
    <div className="community-section-heading">
      <div><h2>{orders ? "Restock list" : "Component stock"}</h2>
        <p>{orders ? "Suggestions use live counts and your restock targets. Adjust quantities before exporting." : "Smart-bin counts drive reorder targets. Simulated counts are shown alongside them."}</p></div>
      <Input className="community-search" aria-label="Search components" allowClear placeholder="Search components" prefix={<Search size={17} />}
        value={search} onChange={event => setSearch(event.target.value)} />
    </div>
    {orders && <div className="community-order-export"><Button type="primary" icon={<Download size={17} />} disabled={!ready.length} onClick={download}>Export order CSV</Button></div>}
    <ResponsiveTable<Row> label={orders ? "Restock order table" : "Component stock table"} rowKey={row => row.part.part_id} dataSource={shown} pagination={false}
      locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={orders ? "No components are due for restock." : "Assign a component to a smart bin to start tracking it."} /> }}
      columns={[
        { title: "Component", width: "36%", render: (_, row) => <><strong>{row.part.name}</strong><div className="community-muted">{componentCategoryPath(row.part).join(" → ")}</div></> },
        { title: "In stock", render: (_, row) => <>
          {row.count === null ?
            <Tag>{!orders && row.virtualLocations.length > 0 && row.locations.length === 0 ? "No smart bin" : "Count unavailable"}</Tag> :
            <span>{row.count}</span>}
          {!orders && row.virtualLocations.length > 0 && <div className="community-muted">{row.simulatedCount} simulated</div>}
        </> },
        ...(orders ? [
          { title: "Target", render: (_: unknown, row: Row) => row.target || "—" },
          { title: "Quantity to order", render: (_: unknown, row: Row) => <InputNumber aria-label={`Quantity to order for ${row.part.name}`}
            min={0} max={1_000_000} precision={0} value={quantity(row)} onChange={value => setQuantities(previous => ({ ...previous, [row.part.part_id]: value ?? row.suggested }))} /> }
        ] : [
          { title: "Location", render: (_: unknown, row: Row) => <>
            {row.locations.length > 0 && <div>{row.locations.join(", ")}</div>}
            {row.virtualLocations.length > 0 && <>
              <Tag color="geekblue">Assigned to virtual</Tag>
              <div className="community-muted">{row.virtualLocations.join(", ")}</div>
            </>}
            {!row.locations.length && !row.virtualLocations.length && "—"}
          </> },
          { title: "Reorder", render: (_: unknown, row: Row) => <Button onClick={() => setEdit(row)}>{row.target ? `${row.threshold} → ${row.target}` : "Set target"}</Button> }
        ])
      ]} />
    <Modal title={edit ? `Restock settings · ${edit.part.name}` : "Restock settings"} open={!!edit} onCancel={() => setEdit(undefined)} footer={null} destroyOnHidden>
      {edit && <Form layout="vertical" requiredMark={false} initialValues={{threshold: edit.threshold, target: edit.target}}
        onFinish={async (values: { threshold: number; target: number }) => {
          setBusy(true);
          try { await run(`/api/community/restock/${idPath(edit.part.part_id)}`, "PUT", values); setEdit(undefined); }
          catch { /* Reported by the main view. */ } finally { setBusy(false); }
        }}>
        <Form.Item label="Reorder at or below" name="threshold" rules={[{required:true}, {type:"integer", min:0}]}><InputNumber min={0} max={1_000_000} /></Form.Item>
        <Form.Item label="Target stock" name="target" extra="Set zero to disable suggestions." rules={[{required:true}, {type:"integer", min:0},
          ({getFieldValue}) => ({ validator: (_, value) => value === 0 || value > getFieldValue("threshold") ? Promise.resolve() : Promise.reject(new Error("Enter a target above the reorder threshold.")) })]}>
          <InputNumber min={0} max={1_000_000} />
        </Form.Item>
        <Button type="primary" htmlType="submit" loading={busy}>Save restock settings</Button>
      </Form>}
    </Modal>
  </>;
}
