import type { TableProps } from "antd";
import { lazy, Suspense, type ComponentType, type Key, type ReactNode } from "react";
import type { DataTableProps } from "./DataTable.js";
import { LoadingBlock } from "./LoadingBlock.js";
import { useIsMd } from "./useMediaQuery.js";

const LazyDataTable = lazy(() => import("./DataTable.js")) as unknown as ComponentType<DataTableProps<object>>;

export type ResponsiveTableProps<T extends object> = {
  /** Accessible name of the data set (read by screen readers for both layouts). */
  label: string;
  rows: readonly T[];
  rowKey: (row: T) => Key;
  /**
   * Columns for the table layout (>= md). Mark secondary columns with antd `responsive`
   * (e.g. `["lg"]`) so a 768-991 px tablet shows only the essential ones.
   */
  columns: NonNullable<TableProps<T>["columns"]>;
  /** One compact card per row for narrow screens (< md): title line first, details below. */
  renderCard: (row: T) => ReactNode;
  /** Shown when `rows` is empty; give a reason in words. */
  empty?: ReactNode;
};

/**
 * Pattern for every list/table in the app: a dense antd Table from md up (horizontal scroll is a
 * safety net, never the plan), a card list below md. Both carry the same facts; nothing is hidden
 * on phones. The Table code is a separate chunk fetched only when a table is first shown.
 */
export function ResponsiveTable<T extends object>({
  label,
  rows,
  rowKey,
  columns,
  renderCard,
  empty,
}: ResponsiveTableProps<T>) {
  const wide = useIsMd();
  const emptyNode = empty === undefined ? null : <div className="ui-rtable__empty">{empty}</div>;
  return (
    <div role="group" aria-label={label} className="ui-rtable">
      {wide ? (
        <Suspense fallback={<LoadingBlock label="Đang tải bảng…" rows={2} />}>
          <LazyDataTable
            rows={rows}
            columns={columns as DataTableProps<object>["columns"]}
            rowKey={rowKey as DataTableProps<object>["rowKey"]}
            {...(empty === undefined ? {} : { empty: { emptyText: empty } })}
          />
        </Suspense>
      ) : rows.length === 0 ? (
        emptyNode
      ) : (
        <ul className="ui-rtable__cards">
          {rows.map((row) => (
            <li key={rowKey(row)} className="ui-rtable__card">
              {renderCard(row)}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
