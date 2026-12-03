import { useState } from "react";
import { Alert, Button, Card, Collapse, Form, Input, Popconfirm, Select, Space, Tag } from "antd";
import { CloudSyncSettings } from "./CloudSyncSettings";
import { Backup } from "./Backup";
import { WallForm } from "./Setup";
import { MqttSecuritySettings } from "../components/MqttSecuritySettings";
import { SoftwareUpdates } from "../components/SoftwareUpdates";
import { idPath, type Run, type WallState } from "./model";

export function Settings({ data, run, openSetup }: { data: WallState; run: Run; openSetup: () => void }) {
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [firmwareId, setFirmwareId] = useState<string>();
  const [installing, setInstalling] = useState(false);
  const firmware = data.dashboard.firmware.find(release => release.firmware_id === firmwareId);
  const eligible = firmware ? data.dashboard.bins.filter(bin => bin.online && firmware.hardware_target && firmware.partition_layout &&
    bin.hardware_target === firmware.hardware_target && bin.partition_layout === firmware.partition_layout && bin.firmware_version !== firmware.version) : [];
  const save = async (method: "PUT" | "DELETE") => {
    setBusy(true);
    try {
      await run("/api/smart-bin-ai/key", method, method === "PUT" ? { key } : undefined);
      setKey("");
    } catch { /* Reported by the main view. */ }
    finally { setBusy(false); }
  };
  return <div className="community-settings">
    <Card size="small" title="Wall and rack">
      <WallForm wall={data.layout.wall} run={run} />
      <Button className="community-settings-action" onClick={openSetup}>Open setup wizard</Button>
    </Card>
    <Card size="small" title="Smart bin AI" extra={<Tag color={data.assistant.configured ? "green" : undefined}>{data.assistant.configured ? "Configured" : "Optional"}</Tag>}>
      <p>Identify components from a photo while assigning the contents of a smart bin. You review the suggestion before saving.</p>
      <p className="community-muted">Only the photo you choose is sent to OpenAI. Requests use your API account.</p>
      <Form layout="vertical" onFinish={() => void save("PUT")}>
        <Form.Item label="OpenAI API key" htmlFor="smartwall-ai-key">
          <Input.Password id="smartwall-ai-key" autoComplete="off" value={key} onChange={event => setKey(event.target.value)} maxLength={512} />
        </Form.Item>
        <Space wrap>
          <Button type="primary" htmlType="submit" loading={busy} disabled={!key.trim()}>Save AI key</Button>
          {data.assistant.saved && <Popconfirm title="Remove the saved AI key?" onConfirm={() => save("DELETE")}><Button danger disabled={busy}>Remove key</Button></Popconfirm>}
        </Space>
      </Form>
      {data.assistant.configured && !data.assistant.saved && <Alert type="info" className="community-settings-action" title="Using a key configured on this computer." />}
    </Card>
    <CloudSyncSettings />
    <Collapse className="community-settings-wide" items={[
      {key: "backup", label: "Backup and restore", children: <Backup />},
      {key: "connection", label: "Bin connection settings", children: <MqttSecuritySettings />},
      {key: "updates", label: "Software updates", children: <>
        <SoftwareUpdates />
        <Card title="Smart-bin firmware" size="small">
          <Space wrap>
            <Select aria-label="Signed firmware release" placeholder="Choose a signed release" value={firmwareId} style={{minWidth: 220}}
              options={data.dashboard.firmware.filter(release => release.signature).map(release => ({value: release.firmware_id, label: `${release.version} · ${release.hardware_target}`}))}
              onChange={setFirmwareId} />
            <Popconfirm title={`Update ${eligible.length} compatible online ${eligible.length === 1 ? "bin" : "bins"}?`} onConfirm={async () => {
              if (!firmware) return;
              setInstalling(true);
              try { await run(`/api/firmware/${idPath(firmware.firmware_id)}/deploy`, "POST", {target:"selected", binIds:eligible.map(bin => bin.bin_id)}); }
              catch { /* Reported by the main view. */ }
              finally {setInstalling(false);}
            }}><Button disabled={!eligible.length} loading={installing}>Update compatible bins</Button></Popconfirm>
          </Space>
        </Card>
      </>}
    ]} />
  </div>;
}
