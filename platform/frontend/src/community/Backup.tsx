import { useState } from "react";
import { Alert, Button, Card, Flex, Input, Popconfirm, Space, Typography } from "antd";
import { api, downloadBackup, jsonRequest } from "../api";

export function Backup() {
  const [recoveryKey, setRecoveryKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function saveBackup() {
    setBusy(true);
    setError("");
    try { await downloadBackup(recoveryKey); }
    catch (failure) { setError(failure instanceof Error ? failure.message : "Could not download the backup."); }
    finally { setBusy(false); }
  }
  return <Flex vertical gap={20}>
    <Card title="Full Wall backup">
      <Space orientation="vertical" size="middle">
        <Typography.Paragraph>Download an encrypted copy of the Wall database with stock, components, stock history and the smart rack.</Typography.Paragraph>
        <Button disabled={busy} onClick={() => setRecoveryKey(Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, "0")).join(""))}>
          {recoveryKey ? "Generate a new recovery key" : "Generate recovery key"}
        </Button>
        {recoveryKey && <>
          <Typography.Text>Save this recovery key in your password vault. You’ll need it to open this backup.</Typography.Text>
          <Input value={recoveryKey} readOnly aria-label="Backup recovery key" />
        </>}
        {error && <Alert type="error" showIcon title={error} />}
        <Button type="primary" size="large" disabled={!recoveryKey} loading={busy} onClick={() => void saveBackup()}>Download encrypted backup</Button>
      </Space>
    </Card>
    <RestoreWallBackup />
  </Flex>;
}

type RestoreCounts = { parts: number; smartBins: number; events: number; bays: number; virtualBins: number };
type RestorePreview = { id: string; counts: RestoreCounts };
const countLabel = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;
type RestoreHealth = { bootId: string; restoreStatus: "restored" | "failed" | null };

function RestoreWallBackup() {
  const [file, setFile] = useState<File>();
  const [key, setKey] = useState("");
  const [preview, setPreview] = useState<RestorePreview>();
  const [busy, setBusy] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [error, setError] = useState("");

  async function review() {
    if (!file) return;
    setBusy(true);
    setError("");
    const body = new FormData();
    body.set("backup", file);
    body.set("recoveryKey", key.trim());
    try {
      setPreview(await api<RestorePreview>("/api/settings/restore/preview", { method: "POST", body }));
      setKey("");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not read this backup.");
    } finally { setBusy(false); }
  }

  async function apply() {
    if (!preview) return;
    setBusy(true);
    setError("");
    try {
      const before = await api<RestoreHealth>("/health/ready", { cache: "no-store" });
      await api("/api/settings/restore/apply", jsonRequest("POST", { id: preview.id, confirm: true }));
      setRestarting(true);
      setPreview(undefined);
      for (let attempt = 0; attempt < 90; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 1000));
        const after = await api<RestoreHealth>("/health/ready", { cache: "no-store" }).catch(() => null);
        if (!after?.bootId || before.bootId === after.bootId) continue;
        if (after.restoreStatus === "restored") {
          window.location.reload();
          return;
        }
        setRestarting(false);
        setError("The Wall restarted, but the backup could not be applied. Reload to sign in and check the Wall.");
        return;
      }
      setError("The restore is queued. If your installation does not restart automatically, restart its Wall service.");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not apply the backup.");
    } finally { setBusy(false); }
  }

  return <Card title="Restore Wall backup">
    <Space orientation="vertical" size="middle">
      <Typography.Paragraph>Upload an encrypted Wall backup to restore stock, components, racks and history on this PC. The restore keeps this PC’s sign-in and runs with cloud sync paused.</Typography.Paragraph>
      {restarting && <Alert type="info" showIcon title="The Wall is restarting" description="You’ll need to sign in again when it comes back." />}
      {error && <Alert type="error" showIcon title={error} />}
      {preview ? <>
        <Alert type="warning" showIcon title="This backup will replace the current local data"
          description={`${countLabel(preview.counts.parts, "catalogue component")} · ${countLabel(preview.counts.smartBins, "smart bin")}${preview.counts.virtualBins ? " · " + countLabel(preview.counts.virtualBins, "virtual bin") : ""} · ${countLabel(preview.counts.bays, "rack bay")} · ${countLabel(preview.counts.events, "stock movement")}. A copy of the current database will be kept on this PC.`} />
        <Space wrap>
          <Button disabled={busy} onClick={() => setPreview(undefined)}>Choose another backup</Button>
          <Popconfirm title="Replace the data on this Wall?" okText="Restore and restart" okButtonProps={{ danger: true }} onConfirm={apply}>
            <Button danger type="primary" loading={busy}>Restore backup</Button>
          </Popconfirm>
        </Space>
      </> : !restarting && <>
        <input type="file" accept=".aes256gcm" aria-label="Encrypted Wall backup" disabled={busy}
          onChange={event => { setFile(event.target.files?.[0]); setError(""); }} />
        <Input.Password aria-label="Recovery key for this backup" autoComplete="off" maxLength={128}
          placeholder="Enter the backup recovery key" value={key} onChange={event => setKey(event.target.value)} disabled={busy} />
        <Button type="primary" loading={busy} disabled={!file || !key.trim()} onClick={() => void review()}>Review backup</Button>
      </>}
    </Space>
  </Card>;
}
