import { ReloadOutlined } from "@ant-design/icons";
import { Alert, Button } from "antd";
import { isStreamLost, STREAM_LOST_DETAIL, STREAM_LOST_TEXT } from "./sessionsView.js";

/** Shown when the shared event stream is down: the lifecycle on screen is the last verified one, not a guess. */
export function StreamLostAlert({ status, onReload }: { status: string; onReload: () => void }) {
  if (!isStreamLost(status)) return null;
  return (
    <Alert
      type="warning"
      showIcon
      role="status"
      title={STREAM_LOST_TEXT}
      description={STREAM_LOST_DETAIL}
      action={
        <Button size="small" icon={<ReloadOutlined aria-hidden />} onClick={onReload}>
          Nạp lại
        </Button>
      }
    />
  );
}
