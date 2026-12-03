import { useEffect, useState } from "react";
import { Alert, Button, Card, Popconfirm, Space, Tag } from "antd";
import { api, jsonRequest } from "../api";
import { ConnectWallModal } from "../components/ConnectWallModal";
import type { CloudSyncState } from "../types";
import { errorMessage } from "./model";

export function CloudSyncSettings() {
  const [state, setState] = useState<CloudSyncState>();
  const [connecting, setConnecting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const refresh = async () => {
    try { setState(await api<CloudSyncState>("/api/sync/status")); }
    catch (failure) { setError(errorMessage(failure)); }
  };
  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), 5000);
    return () => window.clearInterval(timer);
  }, []);
  async function update(mode: "pause" | "enable" | "sync") {
    setBusy(true);
    setError("");
    try {
      const next = await (mode === "sync" ? api<CloudSyncState>("/api/sync/run", jsonRequest("POST", {})) :
        api<CloudSyncState>("/api/sync/settings", jsonRequest("PATCH", { enabled: mode === "enable" })));
      setState(next);
    } catch (failure) { setError(errorMessage(failure)); }
    finally { setBusy(false); }
  }
  return <Card size="small" className="community-settings-wide" title="Cloud sync"
    extra={<Tag color={state?.enabled ? "green" : "geekblue"}>{state?.enabled ? "Enabled" : state?.configured ? "Paused" : "Paid online service"}</Tag>}>
    <p>{state?.configured ?
      [state.companyName, state.wallName ?? state.siteId].filter(Boolean).join(" · ") :
      "Register on e-wall Online for paid sync, then connect this station to an approved workspace."}</p>
    {state?.configured && <p className="community-muted">
      {state.pending} queued{state.lastSuccessAt && ` · Last sync ${new Date(state.lastSuccessAt).toLocaleString()}`}
    </p>}
    {(error || state?.lastError) && <Alert type="warning" showIcon title={error || state?.lastError} />}
    <Space className="community-settings-action" wrap>
      {!state?.configured && <>
        <Button type="primary" href={state?.registrationUrl ?? "https://smartwall.e-nano.io/#signup"} target="_blank" rel="noopener noreferrer">
          Register for cloud sync
        </Button>
        <Button onClick={() => setConnecting(true)}>Connect an existing account</Button>
      </>}
      {state?.configured && (state.enabled ? <>
        <Button loading={busy} onClick={() => void update("sync")}>Sync now</Button>
        <Button disabled={busy} onClick={() => void update("pause")}>Pause sync</Button>
      </> : <Popconfirm title="Enable cloud sync?" description="Shares inventory data with your connected e-wall Online workspace."
        onConfirm={() => update("enable")}><Button type="primary" loading={busy}>Enable sync</Button></Popconfirm>)}
    </Space>
    <ConnectWallModal open={connecting} onClose={() => setConnecting(false)} onConnected={() => {
      setConnecting(false); void refresh();
    }} />
  </Card>;
}
