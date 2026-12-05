import { ReloadOutlined } from "@ant-design/icons";
import { Alert, Button } from "antd";
import type { ReactNode } from "react";

/** Error of a read: fixed Vietnamese text from the view-model, a retry button only when retrying can help. */
export function LoadErrorAlert({
  message,
  extra,
  onRetry,
  retryLabel = "Thử lại",
}: {
  message: string;
  extra?: ReactNode;
  onRetry?: (() => void) | undefined;
  retryLabel?: string;
}) {
  return (
    <Alert
      type="error"
      showIcon
      role="alert"
      title={message}
      description={extra}
      action={
        onRetry === undefined ? undefined : (
          <Button size="small" icon={<ReloadOutlined aria-hidden />} onClick={onRetry}>
            {retryLabel}
          </Button>
        )
      }
    />
  );
}
