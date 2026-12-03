import { useState } from "react";
import { Button, Form, InputNumber, Select, Space, Tag } from "antd";
import { ArrowDownToLine, ArrowUpFromLine, Lightbulb } from "lucide-react";
import type { Part } from "../types";
import { idPath, type RackAction, type Run, type VirtualBin } from "./model";

export function VirtualContents({ bin, parts, run, openComponents }: {
  bin: VirtualBin; parts: Part[]; run: Run; openComponents: () => void;
}) {
  const [partId, setPartId] = useState<string | null>(bin.partId);
  const [pieces, setPieces] = useState<number | null>(1);
  const [pending, setPending] = useState<RackAction | "assign">();
  const busy = pending !== undefined;
  const path = `/api/community/virtual-bins/${idPath(bin.binId)}`;
  const part = parts.find(item => item.part_id === bin.partId);

  async function assign() {
    setPending("assign");
    try {
      await run(`${path}/contents`, "PUT", { partId, quantity: partId && partId === bin.partId ? bin.quantity : 0 });
    } catch { /* Reported by the wall. */ }
    finally { setPending(undefined); }
  }

  async function simulate(action: RackAction) {
    setPending(action);
    try {
      if (action === "find") {
        await run(`${path}/find`);
      } else await run(`${path}/move-stock`, "POST", { action, quantity: pieces });
    } catch { /* Reported by the wall. */ }
    finally { setPending(undefined); }
  }

  return <>
    <div className="community-bin-status">
      <div><span className="community-muted">Simulated count</span><strong aria-live="polite">{part ? bin.quantity : "—"}</strong></div>
      <div><Tag color="blue">Virtual</Tag>{bin.takenOut && <Tag color="gold">In use</Tag>}<p>{part?.name ?? "Unassigned"}</p></div>
    </div>
    <section>
      <h2>Simulate stock movement</h2>
      {part ? <>
        <Space wrap>
          <label htmlFor="simulation-quantity">Pieces</label>
          <InputNumber id="simulation-quantity" min={1} max={1_000_000} precision={0} value={pieces} onChange={setPieces} disabled={busy} />
        </Space>
        <Space wrap>
          <Button icon={<ArrowUpFromLine size={16} />} loading={pending === "pick"} disabled={busy || !pieces || pieces > bin.quantity}
            onClick={() => void simulate("pick")}>Pick pieces</Button>
          <Button type="primary" icon={<ArrowDownToLine size={16} />} loading={pending === "restock"} disabled={busy || !pieces || pieces + bin.quantity > 1_000_000}
            onClick={() => void simulate("restock")}>Add pieces</Button>
        </Space>
      </> : <p className="community-muted">Assign a component below to pick or add pieces.</p>}
    </section>
    {!bin.takenOut && <Button icon={<Lightbulb size={17} />} loading={pending === "find"} disabled={busy} onClick={() => void simulate("find")}>Flash simulated light</Button>}
    <details open={!part}>
      <summary>Bin contents</summary>
      <div className="community-inspector-section">
      {parts.length > 0 ? <Form layout="vertical" requiredMark={false} onFinish={() => void assign()}>
        <Form.Item label="Simulated component" htmlFor="virtual-part">
          <Select id="virtual-part" allowClear value={partId} placeholder="Choose a component" disabled={busy} showSearch optionFilterProp="label"
            options={parts.map(item => ({value: item.part_id, label: item.name}))} onChange={value => setPartId(value ?? null)} />
        </Form.Item>
        <Button type="primary" htmlType="submit" loading={pending === "assign"} disabled={busy || partId === bin.partId}>Save simulated contents</Button>
      </Form> : <Button onClick={openComponents}>Add a component in Components</Button>}
      </div>
    </details>
  </>;
}
