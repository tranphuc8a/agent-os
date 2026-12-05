import { ReloadOutlined } from "@ant-design/icons";
import { Alert, Button } from "antd";
import { MESSAGES, type ApiErrorKind } from "../api/client.js";

export type ErrorStateProps = {
  kind: ApiErrorKind;
  title?: string;
  onRetry?: () => void;
  retrying?: boolean;
  /** Reference the user can quote when asking for help; opaque, never a stack or path. */
  correlationId?: string | undefined;
};

/**
 * Fixed message per error kind: server text, stacks and paths never reach the screen.
 * Retry is offered only when the caller can actually retry.
 */
export function ErrorState({ kind, title = "Không thực hiện được", onRetry, retrying = false, correlationId }: ErrorStateProps) {
  return (
    <Alert
      type="error"
      showIcon
      title={title}
      description={
        <>
          {MESSAGES[kind]}
          {correlationId === undefined ? null : <span className="ui-muted"> (mã tham chiếu: {correlationId})</span>}
        </>
      }
      action={
        onRetry === undefined ? undefined : (
          <Button size="small" icon={<ReloadOutlined aria-hidden />} loading={retrying} onClick={onRetry}>
            Thử lại
          </Button>
        )
      }
    />
  );
}
