import { useState } from "react";
import { ResponsiveTable } from "./ResponsiveTable";
import { Alert, Button, Empty, Form, Input, Modal, Select, Space, Tag } from "antd";
import { Box, Pencil, Plus, Search } from "lucide-react";
import { rackAddress } from "../../../shared/smart-rack.js";
import type { Bin, Part } from "../types";
import { childTypeOptions, componentCategoryPath } from "../categoryPaths";
import { Contents } from "./Contents";
import { ClassificationField, cleanCategoryPath } from "./Classification";
import { binLocation, idPath, newPartId, virtualBinsByPart, type Layout, type Run } from "./model";

type Details = { name: string; categoryPath: string[]; description: string };

export function Components({ parts, bins, layout, run, onAssigned }: {
  parts: Part[]; bins: Bin[]; layout: Layout; run: Run; onAssigned: () => Promise<void>;
}) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<string>();
  const [subcategory, setSubcategory] = useState<string>();
  const [editor, setEditor] = useState<Part | "new">();
  const [saving, setSaving] = useState(false);
  const [assignment, setAssignment] = useState<Part>();
  const [destination, setDestination] = useState<string>();
  const [assigning, setAssigning] = useState(false);
  const virtualOptions = layout.virtualBins.filter(bin => !bin.partId && !bin.takenOut);
  const physicalOptions = bins.filter(bin => bin.online && !bin.part_id && !layout.positions.some(position => position.binId === bin.bin_id && position.takenOut));
  const activeVirtual = virtualOptions.find(bin => `virtual:${bin.binId}` === destination);
  const activePhysical = physicalOptions.find(bin => `smart:${bin.bin_id}` === destination);
  const closeAssignment = () => { setAssignment(undefined); setDestination(undefined); };
  async function assignVirtual() {
    if (!assignment || !activeVirtual) return;
    setAssigning(true);
    try {
      await run(`/api/community/virtual-bins/${idPath(activeVirtual.binId)}/assign`, "POST", { partId: assignment.part_id });
      closeAssignment();
    } catch { /* Reported by the workspace. */ }
    finally { setAssigning(false); }
  }
  const current = editor === "new" ? undefined : editor;
  const term = query.trim().toLowerCase();
  const assignments = virtualBinsByPart(layout.virtualBins);
  const paths = parts.map(componentCategoryPath);
  const filtered = Boolean(term || category || subcategory);
  const visible = parts.filter((part, index) => {
    const path = paths[index]!;
    return (!category || category === path[0]) && (!subcategory || subcategory === path[1]) &&
      [part.name, ...path, part.description, part.part_id].some(value => value.toLowerCase().includes(term));
  });

  async function save(values: Details) {
    setSaving(true);
    const details = { ...values, categoryPath: cleanCategoryPath(values.categoryPath), description: values.description ?? "" };
    try {
      if (current) await run(`/api/parts/${idPath(current.part_id)}`, "PATCH", details);
      else await run("/api/parts", "POST", { partId: newPartId(), ...details });
      setEditor(undefined);
    } catch { /* The workspace reports the error. */ }
    finally { setSaving(false); }
  }

  return <>
    <div className="community-section-heading">
      <div><h2>Component catalogue</h2><p>Create components and assign them to available bins.</p></div>
      <div className="community-catalog-actions">
        <Input className="community-search" value={query} onChange={event => setQuery(event.target.value)}
          placeholder="Search components" aria-label="Search components" allowClear prefix={<Search size={17} />} />
        <Button type="primary" icon={<Plus size={16} />} onClick={() => setEditor("new")}>Add component</Button>
      </div>
    </div>
    <div className="community-catalog-filters">
      <Select aria-label="Filter by category" placeholder="All categories" allowClear value={category}
        options={childTypeOptions(paths, [])} onChange={value => { setCategory(value); setSubcategory(undefined); }} />
      {category && <Select aria-label="Filter by subcategory" placeholder="All subcategories" allowClear
        value={subcategory} options={childTypeOptions(paths, [category])} onChange={setSubcategory} />}
    </div>
    <ResponsiveTable<Part> label="Component catalogue table" rowKey="part_id" dataSource={visible} pagination={false}
      locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={filtered ? "No components match your search." : "The catalogue is empty."} /> }}
      columns={[
        { title: "Component", width: "42%", render: (_, part) => <>
          <strong>{part.name}</strong>
          {part.description && <p className="community-muted community-catalog-description">{part.description}</p>}
        </> },
        { title: "Classification", render: (_, part) => componentCategoryPath(part).join(" → ") },
        { title: "Bin assignments", render: (_, part) => {
          const virtual = assignments.get(part.part_id);
          if (!part.bin_count && !virtual) return <Tag>Unassigned</Tag>;
          return <>
            {part.bin_count > 0 && <Tag>{part.bin_count} {part.bin_count === 1 ? "smart bin" : "smart bins"}</Tag>}
            {virtual && <>
              <Tag color="geekblue">Assigned to virtual</Tag>
              <div className="community-muted">{virtual.map(binLocation).join(", ")}</div>
            </>}
          </>;
        } },
        { title: "Actions", width: 138, render: (_, part) => <Space wrap size={6}>
          <Button icon={<Box size={14} />} aria-label={`Assign ${part.name} to a bin`}
            onClick={() => { setDestination(undefined); setAssignment(part); }}>Assign</Button>
          <Button icon={<Pencil size={14} />} aria-label={`Edit ${part.name}`} onClick={() => setEditor(part)}>Edit</Button>
        </Space> }
      ]} />
    <Modal title={assignment ? `Assign ${assignment.name} to a bin` : "Assign to a bin"} open={!!assignment} destroyOnHidden
      onCancel={closeAssignment} footer={null} closable={!assigning} mask={{ closable: !assigning }}>
      {virtualOptions.length + physicalOptions.length > 0 ? <div className="community-inspector-section">
        <Select aria-label="Choose an available bin" placeholder="Choose an available bin" value={destination} disabled={assigning}
          onChange={setDestination} options={[
            ...virtualOptions.map(bin => ({value: `virtual:${bin.binId}`, label: `Virtual · ${rackAddress(bin)}`})),
            ...physicalOptions.map(bin => {
              const position = layout.positions.find(item => item.binId === bin.bin_id);
              return {value: `smart:${bin.bin_id}`, label: `Smart · ${position ? rackAddress(position) + " · " : ""}${bin.bin_id}`};
            })
          ]} />
        {activeVirtual && <Space><Button type="primary" loading={assigning} onClick={() => void assignVirtual()}>Assign component</Button></Space>}
        {assignment && activePhysical && <Contents key={activePhysical.bin_id} bin={activePhysical} parts={parts}
          assignmentPart={assignment} aiEnabled={false} onAssigned={async () => { await onAssigned(); closeAssignment(); }} />}
      </div> : <Alert type="info" showIcon title="No available bins" description="Add a virtual bin on Live Wall or connect an unassigned smart bin." />}
    </Modal>
    <Modal title={current ? "Edit component" : "Add component"} open={editor !== undefined} width={670} destroyOnHidden
      onCancel={() => setEditor(undefined)} closable={!saving} mask={{ closable: !saving }} keyboard={!saving} footer={null}>
      {editor !== undefined && <Form layout="vertical" requiredMark={false} onFinish={save}
        initialValues={{ name: current?.name, categoryPath: current ? componentCategoryPath(current) : [], description: current?.description }}>
        <Form.Item label="Component name" name="name" rules={[{ required: true, whitespace: true }]}><Input maxLength={100} autoFocus /></Form.Item>
        <ClassificationField parts={parts} />
        <Form.Item label="Description" name="description"><Input.TextArea rows={3} maxLength={240} /></Form.Item>
        <Button type="primary" htmlType="submit" loading={saving}>Save component</Button>
      </Form>}
    </Modal>
  </>;
}
