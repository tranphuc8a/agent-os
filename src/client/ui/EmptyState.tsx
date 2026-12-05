import { Empty } from "antd";
import type { ReactNode } from "react";

export type EmptyStateProps = {
  /** Why the area is empty, in words (never a blank panel). */
  description: ReactNode;
  action?: ReactNode;
};

export function EmptyState({ description, action }: EmptyStateProps) {
  return (
    <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={description}>
      {action}
    </Empty>
  );
}
