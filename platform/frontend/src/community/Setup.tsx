import { useState } from "react";
import { Alert, Button, Card, Form, Input, InputNumber, Segmented, Select, Space, Steps, Tag } from "antd";
import { CheckCircle2, Radio, Scale, Wifi } from "lucide-react";
import { maxBays, rackAddress } from "../../../shared/smart-rack.js";
import { Contents } from "./Contents";
import { PlacementForm, VirtualPlacement } from "./Rack";
import { confirmedCommand, confirmedLiveCount, errorMessage, type Wall, type WallState, type Run } from "./model";

export function WallForm({ wall, run, onSaved, button = "Save wall" }: { wall: Wall; run: Run; onSaved?: () => void; button?: string }) {
  const [busy, setBusy] = useState(false);
  return <Form layout="vertical" requiredMark={false} initialValues={{name: wall.name, bays: wall.bays}}
    onFinish={async (values: {name: string; bays: number}) => {
      setBusy(true);
      try { await run("/api/community/wall", "PUT", values); onSaved?.(); }
      catch { /* Reported by the parent. */ }
      finally { setBusy(false); }
    }}>
    <div className="community-fields">
      <Form.Item name="name" label="Wall name" rules={[{required:true, whitespace:true}]}><Input maxLength={80} /></Form.Item>
      <Form.Item name="bays" label="Rack bays" extra="Eight shelves per bay." rules={[{required:true}, {type:"integer", min:1, max:maxBays}]}>
        <InputNumber min={1} max={maxBays} precision={0} />
      </Form.Item>
    </div>
    <Button type="primary" htmlType="submit" loading={busy}>{button}</Button>
  </Form>;
}

export function Setup({ data, run, refresh, finish, error }: { data: WallState; run: Run; refresh: () => Promise<void>; finish: () => Promise<void>; error: string }) {
  const [step, setStep] = useState(0);
  const [kind, setKind] = useState<"hardware" | "virtual">("hardware");
  const [virtualPlaced, setVirtualPlaced] = useState(false);
  const [binId, setBinId] = useState("");
  const [tared, setTared] = useState(false);
  const [calibrated, setCalibrated] = useState(false);
  const [weight, setWeight] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [commandError, setCommandError] = useState("");
  const { dashboard, layout, assistant } = data;
  const discovered = dashboard.bins.filter(bin => bin.online);
  const bin = dashboard.bins.find(bin => bin.bin_id === binId);
  const placement = layout.positions.find(position => position.binId === binId);
  const counted = bin ? confirmedLiveCount(bin) : null;

  async function calibrate(command: "tare" | "calibrate") {
    setBusy(true);
    setCommandError("");
    try {
      await confirmedCommand(binId, command, command === "calibrate" ? {knownWeightGrams: weight} : {});
      if (command === "tare") { setTared(true); setCalibrated(false); }
      else setCalibrated(true);
      await refresh();
    } catch (failure) { setCommandError(errorMessage(failure)); }
    finally { setBusy(false); }
  }
  async function openWall() {
    setBusy(true);
    try { await finish(); }
    catch { /* Reported by the parent. */ }
    finally { setBusy(false); }
  }

  return <main className="community-setup">
    <div className="community-setup-intro"><div className="community-mark"><Radio size={25} /></div>
      <div><h1>Set up your wall</h1><p>Place your first bin on the rack.</p></div>
    </div>
    <Card className="community-setup-card">
      <Steps size="small" current={step} items={(kind === "virtual" ? ["Your wall", "Add a bin"] : ["Your wall", "Add a bin", "Calibrate", "First count"]).map(title => ({ title }))} />
      {error && <Alert type="error" title={error} showIcon />}
      {step === 0 && <section>
        <h2>Name your wall</h2><p>Choose how many smart-rack bays you have. You can add more in Settings.</p>
        <WallForm wall={layout.wall} run={run} onSaved={() => setStep(1)} button="Save and continue" />
      </section>}
      {step === 1 && <section>
        <h2>Add your first bin</h2>
        <Segmented aria-label="First bin type" value={kind}
          options={[{label:"Connect physical bin", value:"hardware"}, {label:"Add virtual bin", value:"virtual"}]} onChange={setKind} />
        {kind === "virtual" ? <>
          <p>Reserve a rack position now. You can link an online smart bin to it later from Live Wall.</p>
          {virtualPlaced ? <>
            <Alert type="success" showIcon title="Virtual bin placed" />
            <Button type="primary" loading={busy} onClick={() => void openWall()}>Open live wall</Button>
          </> : <VirtualPlacement layout={layout} run={run} onDone={() => setVirtualPlaced(true)} />}
        </> : <>
        <h3 className="community-setup-subheading"><Wifi size={19} /> Connect and place a bin</h3>
        <p>Power on the bin and scan the setup QR code on its display. Join the bin’s setup network and connect it to the same Wi-Fi or LAN as this wall.</p>
        <Alert type={dashboard.mqtt.connected ? "success" : "warning"} showIcon title={dashboard.mqtt.connected ? "Bin connection service online" : "Waiting for the bin connection service"}
          description={dashboard.mqtt.connected ? `${discovered.length} online smart ${discovered.length === 1 ? "bin" : "bins"} discovered` : "Check that your Wall and its MQTT broker are running."} />
        <label htmlFor="setup-bin">Connected smart bin</label>
        <Select id="setup-bin" aria-label="Connected smart bin" placeholder="Select a discovered bin" value={binId || undefined}
          options={discovered.map(item => ({ value: item.bin_id, label: item.bin_id }))}
          onChange={id => {setBinId(id); setTared(false); setCalibrated(false); setWeight(null); setCommandError("");}} />
        {bin && <>
          {placement && <p>Placed at <Tag>{rackAddress(placement)}</Tag></p>}
          <PlacementForm key={binId} bin={bin} layout={layout} run={run} />
          <Button disabled={!placement || !bin.online} type="primary" onClick={() => setStep(2)}>Continue to calibration</Button>
        </>}
        </>}
      </section>}
      {step === 2 && <section>
        <h2><Scale size={20} /> Calibrate {binId}</h2>
        <p>Empty the bin, keep it still and tare it. Then add a known weight and tell the wall how much it weighs.</p>
        {commandError && <Alert type="error" title={commandError} showIcon />}
        <Space wrap>
          <Button loading={busy} disabled={!bin?.online} onClick={() => void calibrate("tare")}>{tared ? "Tare again" : "Tare empty bin"}</Button>
          {tared && <Tag color="green">Tare confirmed</Tag>}
        </Space>
        <div className="community-fields">
          <label>Known weight (g)<InputNumber aria-label="Known weight (g)" min={0.1} max={100_000} value={weight} onChange={setWeight} disabled={!tared || busy} /></label>
          <Button loading={busy} disabled={!bin?.online || !tared || !weight || weight <= 0} onClick={() => void calibrate("calibrate")}>Calibrate with weight</Button>
        </div>
        {calibrated && <Alert type="success" title="Calibration confirmed" showIcon description="Remove the calibration weight before adding components." />}
        <Button type="primary" disabled={!calibrated || busy} onClick={() => setStep(3)}>Continue to first count</Button>
      </section>}
      {step === 3 && <section>
        <h2><CheckCircle2 size={20} /> Read the first stock count</h2>
        <p>Add a counted sample of a single component. Wait for the bin to settle, then assign the component.</p>
        {bin && <Contents key={binId} bin={bin} parts={dashboard.parts} aiEnabled={assistant.configured} onAssigned={refresh} />}
        {counted !== null && <Alert type="success" showIcon title={`${counted} pieces · ${bin?.part_name ?? binId}`} />}
        <Button type="primary" loading={busy} disabled={counted === null} onClick={() => void openWall()}>Open live wall</Button>
      </section>}
      <div className="community-setup-footer">
        <Button type="text" disabled={busy} onClick={() => void openWall()}>Set up later</Button>
        {step > 0 && <Button disabled={busy} onClick={() => setStep(step - 1)}>Back</Button>}
      </div>
    </Card>
  </main>;
}
