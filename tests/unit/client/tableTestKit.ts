import type { TableProps } from "antd";

type Columns<T> = NonNullable<TableProps<T>["columns"]>;

/** Below its breakpoint antd hides columns with `responsive`; server rendering has no viewport, so tests show them all. */
export function showAllColumns<T>(columns: Columns<T>): Columns<T> {
  return columns.map((column) => ({ ...column, responsive: undefined }));
}
