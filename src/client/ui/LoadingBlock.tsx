import { Skeleton } from "antd";

export type LoadingBlockProps = {
  /** Spoken to screen readers; the skeleton itself never claims the content is ready. */
  label?: string;
  rows?: number;
};

export function LoadingBlock({ label = "Đang tải…", rows = 3 }: LoadingBlockProps) {
  return (
    <div role="status" aria-busy="true" className="ui-loading">
      <span className="ui-sr-only">{label}</span>
      <div aria-hidden="true">
        <Skeleton active title paragraph={{ rows }} />
      </div>
    </div>
  );
}
