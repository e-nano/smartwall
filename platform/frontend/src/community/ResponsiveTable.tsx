import { Table, type TableProps } from "antd";
import type { ColumnType } from "antd/es/table";

type Props<Row extends object> = Omit<TableProps<Row>, "columns" | "scroll"> & {
  label: string;
  columns: (Omit<ColumnType<Row>, "title" | "onCell"> & { title: string })[];
};

export function ResponsiveTable<Row extends object>({ label, columns, ...props }: Props<Row>) {
  return <div className="community-table-region" role="region" aria-label={label}>
    <Table<Row> {...props} className="community-table" tableLayout="fixed"
      columns={columns.map(column => ({
        ...column,
        onCell: () => ({ "data-cell-label": column.title } as React.TdHTMLAttributes<HTMLTableCellElement>)
      }))} />
  </div>;
}
