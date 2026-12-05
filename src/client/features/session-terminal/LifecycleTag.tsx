import type { SessionLifecycle } from "../../../shared/contracts/index.js";
import { StatusTag } from "../../ui/StatusTag.js";
import { describeLifecycle } from "./sessionsView.js";

/** Lifecycle as a text label with tone and icon; `live` makes it a polite status region (the one place state changes are announced). */
export function LifecycleTag({ lifecycle, live = false }: { lifecycle: SessionLifecycle; live?: boolean }) {
  const view = describeLifecycle(lifecycle);
  return <StatusTag label={view.label} tone={view.tone} {...(live ? { live: true, prefix: "Trạng thái" } : {})} />;
}
