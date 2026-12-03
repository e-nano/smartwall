import { useId } from "react";
import { AutoComplete, Button, Form } from "antd";
import { Plus, X } from "lucide-react";
import { childTypeOptions, componentCategoryPath } from "../categoryPaths";
import { COMPONENT_TAXONOMY } from "../componentTaxonomy";
import type { Part } from "../types";

const standardPaths = COMPONENT_TAXONOMY.flatMap(({ category, subcategories }) =>
  Array.from(subcategories, subcategory => [category, subcategory]));
const fastenerTypes = new Set(["Screws", "Bolts", "Nuts", "Washers & Spacers", "Threaded Rods & Studs", "Pins", "Rivets & Rivet Nuts", "Inserts", "Circlips & Retaining Rings"]);
const builtInPaths = [...standardPaths, ...standardPaths.filter(([category]) => fastenerTypes.has(category))
  .map(path => ["Fasteners", ...path])];

export function cleanCategoryPath(path?: string[]) {
  return path?.map(level => level.trim()).filter(Boolean) ?? [];
}

export function ClassificationField({ parts }: { parts: Part[] }) {
  return <Form.Item name="categoryPath" rules={[{
    validator: (_, value?: string[]) => {
      if (!value?.[0]?.trim()) return Promise.reject(new Error("Choose or enter a category."));
      const populated = cleanCategoryPath(value);
      const complete = value.slice(0, populated.length).every(level => level.trim());
      return complete ? Promise.resolve() : Promise.reject(new Error("Fill in the parent category for each subtype."));
    }
  }]}><Classification parts={parts} /></Form.Item>;
}

function Classification({ parts, value = [], onChange }: {
  parts: Part[]; value?: string[]; onChange?: (path: string[]) => void;
}) {
  const id = useId();
  const paths = [...builtInPaths, ...parts.map(componentCategoryPath)];
  const visible = value.length >= 2 ? value : [value[0] ?? "", ""];
  return <fieldset className="community-classification">
    <legend>Classification</legend>
    <div className="community-category-fields">
      {visible.map((level, index) => {
        const label = index === 0 ? "Category" : index === 1 ? "Subcategory" : `Subtype ${index - 1}`;
        return <div className="community-category-level" key={index}>
          <label htmlFor={`${id}-${index}`}>{label}</label>
          <div className="community-category-input">
            <AutoComplete id={`${id}-${index}`} aria-label={label} value={level} maxLength={100} allowClear
              placeholder={index === 0 ? "Choose or enter a category" : "Choose or enter a type"}
              options={childTypeOptions(paths, visible.slice(0, index).map(name => name.trim()))}
              filterOption={(input, option) => String(option?.value).toLowerCase().includes(input.trim().toLowerCase())}
              onChange={next => onChange?.(visible.map((name, position) => position === index ? next : name))} />
            {index >= 2 && <Button type="text" icon={<X size={15} />} aria-label={`Remove ${label.toLowerCase()} and its subtypes`}
              onClick={() => onChange?.(visible.slice(0, index))} />}
          </div>
        </div>;
      })}
    </div>
    <Button type="dashed" icon={<Plus size={15} />} disabled={!visible.every(level => level.trim())}
      onClick={() => onChange?.([...visible, ""])}>Add nested subtype</Button>
  </fieldset>;
}
