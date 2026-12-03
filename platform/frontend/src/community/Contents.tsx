import { useState } from "react";
import { Alert, Button, Form, Input, InputNumber, Select, Space } from "antd";
import { Sparkles } from "lucide-react";
import type { Bin, Part } from "../types";
import { api, jsonRequest } from "../api";
import { ClassificationField, cleanCategoryPath } from "./Classification";
import { errorMessage, idPath, newPartId } from "./model";

type Fields = { partId?: string; name?: string; description?: string; categoryPath?: string[]; quantity?: number };
type Suggestion = { name: string; description: string; category: string; uncertainty: string };

async function componentPhoto(file: File) {
  if (file.size > 10 * 1024 * 1024) throw new Error("Choose a photo under 10 MB.");
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) throw new Error("Choose a JPEG, PNG or WebP photo.");
  const image = await createImageBitmap(file).catch(() => { throw new Error("This photo could not be opened."); });
  try {
    const scale = Math.min(1, 1280 / Math.max(image.width, image.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Could not prepare this photo.");
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const data = canvas.toDataURL("image/jpeg", 0.75);
    if (data.length > 690_000) throw new Error("Use a smaller or less detailed photo.");
    return data;
  } finally { image.close(); }
}

export function Contents({ bin, parts, aiEnabled, onAssigned, assignmentPart }: {
  bin: Bin; parts: Part[]; aiEnabled: boolean; onAssigned: () => Promise<void>; assignmentPart?: Part;
}) {
  const [form] = Form.useForm<Fields>();
  const [created, setCreated] = useState<{ part_id: string; name: string }>();
  const [photo, setPhoto] = useState<File>();
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [identifying, setIdentifying] = useState(false);
  const choice = Form.useWatch("partId", form) ?? assignmentPart?.part_id ?? bin.part_id ?? "new";
  const newPart = choice === "new";
  const choicePart = parts.find(part => part.part_id === choice);
  const needsSample = newPart || !choicePart?.weight_calibrated || choice === bin.part_id;

  async function identify() {
    if (!photo) return;
    setIdentifying(true);
    setNotice("");
    setError("");
    try {
      const result = await api<Suggestion>(`/api/smart-bin-ai/bins/${idPath(bin.bin_id)}/identify`,
        jsonRequest("POST", { images: [await componentPhoto(photo)] }));
      if (result.name) form.setFieldsValue({ name: result.name, description: result.description, ...(result.category ? {categoryPath: [result.category]} : {}) });
      setNotice([result.name ? "Review the suggested details before assigning." : "No single component could be identified.", result.uncertainty].filter(Boolean).join(" "));
    } catch (failure) { setError(errorMessage(failure)); }
    finally { setIdentifying(false); }
  }

  async function submit(values: Fields) {
    setBusy(true);
    setError("");
    try {
      let partId = values.partId!;
      if (partId === "new") {
        const part = await api<{part_id: string; name: string}>("/api/parts", jsonRequest("POST", {
          partId: newPartId(), name: values.name, description: values.description ?? "", categoryPath: cleanCategoryPath(values.categoryPath)
        }));
        partId = part.part_id;
        setCreated(part);
        form.setFieldValue("partId", partId);
      }

      const relearn = bin.part_id === partId;
      await api(`/api/bins/${idPath(bin.bin_id)}/${relearn ? "relearn-weight" : "assign"}`, jsonRequest("POST",
        relearn ? { initialQuantity: values.quantity } : { partId, ...(needsSample ? { initialQuantity: values.quantity } : {}) }));
      await onAssigned();
      setNotice(relearn ? "Weight per piece updated." : "Component assigned. The bin will send its live count.");
    } catch (failure) { setError(errorMessage(failure)); }
    finally { setBusy(false); }
  }

  return <Form form={form} layout="vertical" requiredMark={false} initialValues={{partId: assignmentPart?.part_id ?? bin.part_id ?? "new", categoryPath: []}} onFinish={submit}>
    <Form.Item name="partId" label="Component"><Select disabled={!!assignmentPart} showSearch optionFilterProp="label" options={[
      {value: "new", label: "Add a new component"},
      ...parts.map(part => ({value: part.part_id, label: part.name})),
      ...(created && !parts.some(part => part.part_id === created.part_id) ? [{value: created.part_id, label: created.name}] : [])
    ]} /></Form.Item>
    {newPart && <>
      {aiEnabled && <div className="community-ai-photo">
        <label>Identify from photo<input aria-label="Component photo" type="file" accept="image/jpeg,image/png,image/webp" onChange={event => setPhoto(event.target.files?.[0])} /></label>
        <Button icon={<Sparkles size={16} />} disabled={!photo || busy} loading={identifying} onClick={() => void identify()}>Identify</Button>
        <small>The selected photo is sent to OpenAI for identification.</small>
      </div>}
      <Form.Item name="name" label="Component name" rules={[{required: true, whitespace: true}]}><Input maxLength={100} /></Form.Item>
      <ClassificationField parts={parts} />
      <Form.Item name="description" label="Description"><Input.TextArea rows={2} maxLength={240} /></Form.Item>
    </>}
    {needsSample && <Form.Item name="quantity" label="Pieces currently in the bin" extra="Add a counted sample and wait for the weight to settle." rules={[{required: true}, {type: "integer", min: 1}]}>
      <InputNumber min={1} max={1_000_000} precision={0} />
    </Form.Item>}
    <Space orientation="vertical" size="middle">
      {notice && <Alert type="info" title={notice} showIcon />}
      {error && <Alert type="error" title={error} showIcon />}
      <Button type="primary" htmlType="submit" loading={busy}
        disabled={identifying || !bin.online || (needsSample && (!bin.measurement_stable || (bin.net_weight_grams ?? 0) <= 0))}>
        {choice === bin.part_id ? "Relearn piece weight" : "Assign component"}
      </Button>
      {!bin.online && <span className="community-muted">Connect this bin to update its contents.</span>}
      {Boolean(bin.online) && needsSample && (!bin.measurement_stable || (bin.net_weight_grams ?? 0) <= 0) &&
        <span className="community-muted">Waiting for a stable, positive sample weight.</span>}
    </Space>
  </Form>;
}
