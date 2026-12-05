import { ReloadOutlined } from "@ant-design/icons";
import { Alert, Button } from "antd";
import type { ReactNode } from "react";

export type LoadErrorAlertProps = {
  /** Fixed, already-localized text (never a raw server message). */
  message: ReactNode;
  title?: string;
  /** Offered only when calling again can help (not for a missing session). */
  onRetry?: (() => void) | undefined;
  retrying?: boolean;
};

/** Error block for a failed read whose text is already resolved by the feature (e.g. a per-code message). */
export function LoadErrorAlert({ message, title = "Không tải được dữ liệu", onRetry, retrying = false }: LoadErrorAlertProps) {
  return (
    <Alert
      type="error"
      showIcon
      role="alert"
      title={title}
      description={message}
      action={
        onRetry === undefined ? undefined : (
          <Button size="small" icon={<ReloadOutlined aria-hidden />} loading={retrying} onClick={onRetry}>
            Thử tải lại
          </Button>
        )
      }
    />
  );
}
