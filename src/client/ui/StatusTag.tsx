import {
  CheckCircleOutlined,
  CloseCircleOutlined,
  ExclamationCircleOutlined,
  MinusCircleOutlined,
  SyncOutlined,
} from "@ant-design/icons";
import { Tag } from "antd";
import type { ReactNode } from "react";

/** Visual meaning only; the caller decides which state maps to which tone. */
export type StatusTone = "success" | "error" | "warning" | "processing" | "neutral";

/** Colours live in ui.css (`.ui-status-tag--<tone>`), checked for >= 4.5:1 text contrast in both schemes. */
const ICON: Record<StatusTone, ReactNode> = {
  success: <CheckCircleOutlined aria-hidden />,
  error: <CloseCircleOutlined aria-hidden />,
  warning: <ExclamationCircleOutlined aria-hidden />,
  processing: <SyncOutlined spin aria-hidden />,
  neutral: <MinusCircleOutlined aria-hidden />,
};

export type StatusTagProps = {
  /** Already-translated text (UX-017: a state is never conveyed by colour or icon alone). */
  label: string;
  tone: StatusTone;
  /** Prefix kept for assistive tech and tooltips when the visible text is shortened. */
  prefix?: string;
  /** Marks the tag as a polite live region (connection/session indicators). */
  live?: boolean;
  className?: string;
};

export function StatusTag({ label, tone, prefix, live = false, className }: StatusTagProps) {
  const full = prefix === undefined ? label : `${prefix}: ${label}`;
  return (
    <Tag
      icon={ICON[tone]}
      variant="outlined"
      {...(live ? { role: "status" } : {})}
      className={`ui-status-tag ui-status-tag--${tone}${className === undefined ? "" : ` ${className}`}`}
    >
      {full}
    </Tag>
  );
}
