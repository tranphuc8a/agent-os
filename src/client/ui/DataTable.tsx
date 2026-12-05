import { Table, type TableProps } from "antd";
import type { Key } from "react";

export type DataTableProps<T extends object> = {
  rows: readonly T[];
  columns: NonNullable<TableProps<T>["columns"]>;
  rowKey: (row: T) => Key;
  empty?: TableProps<T>["locale"];
};

/** antd Table with the app defaults. Loaded on demand by ResponsiveTable: Table drags in ~100 kB gzip of select/tree/pagination code. */
export default function DataTable<T extends object>({ rows, columns, rowKey, empty }: DataTableProps<T>) {
  return (
    <Table<T>
      size="small"
      pagination={false}
      dataSource={[...rows]}
      columns={columns}
      rowKey={rowKey}
      scroll={{ x: "max-content" }}
      {...(empty === undefined ? {} : { locale: empty })}
    />
  );
}
