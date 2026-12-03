import { useState } from "react";
import { Button, Form, Select } from "antd";
import type { RackPosition } from "../../../shared/smart-rack.js";
import { idPath, type Run, type WallState } from "./model";

export function VirtualBinLink({ position, kind, data, run, onLinked }: {
  position: RackPosition; kind: "virtual" | "empty"; data: WallState; run: Run; onLinked: (binId: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const placed = new Set(data.layout.positions.map(position => position.binId));
  const available = data.dashboard.bins.filter(bin => bin.online && !placed.has(bin.bin_id));

  return <section>
    <h2>Link a physical smart bin</h2>
    {available.length ? <Form layout="vertical" requiredMark={false} onFinish={async ({ binId }: { binId: string }) => {
      setBusy(true);
      try {
        const target = kind === "virtual" ? "virtual-bins" : "empty-docks";
        await run(`/api/community/${target}/${idPath(position.binId)}/link`, "POST", {binId});
        onLinked(binId);
      } catch { /* The main view reports the error. */ }
      finally { setBusy(false); }
    }}>
      <Form.Item label="Online smart bin" name="binId" rules={[{required: true}]}>
        <Select options={available.map(bin => ({value: bin.bin_id, label: bin.part_name ? `${bin.bin_id} · ${bin.part_name}` : bin.bin_id}))} />
      </Form.Item>
      <Button type="primary" htmlType="submit" loading={busy}>Link smart bin</Button>
    </Form> : <p className="community-muted">Connect an unplaced smart bin to link it to this rack position.</p>}
  </section>;
}
