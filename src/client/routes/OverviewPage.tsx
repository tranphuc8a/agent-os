import { useOutletContext } from "react-router-dom";
import { PAGES } from "../app/navigation.js";
import {
  ConnectionBadge,
  ConnectionDetail,
  LastCheckText,
} from "../features/connection/ConnectionStatus.js";
import { DiagnosticsCard } from "../features/diagnostics/DiagnosticsCard.js";
import { RecentEventsCard } from "../features/events/RecentEventsCard.js";
import type { ShellContext } from "../app/AppLayout.js";

export function OverviewPage() {
  const { connection, stream } = useOutletContext<ShellContext>();
  const placeholders = PAGES.filter((page) => page.placeholder);

  return (
    <article className="page">
      <h1>Tổng quan</h1>

      <section className="card" aria-labelledby="backend-heading">
        <h2 id="backend-heading">Kết nối backend</h2>
        <p>
          <ConnectionBadge state={connection} />
        </p>
        <p>
          <ConnectionDetail state={connection} />
        </p>
        <p>
          <LastCheckText state={connection} />
        </p>
      </section>

      <DiagnosticsCard />

      <RecentEventsCard stream={stream} />

      <section className="card" aria-labelledby="project-heading">
        <h2 id="project-heading">Trạng thái dự án</h2>
        <p>
          <strong>Phase 0 — demo D0:</strong> khung giao diện, điều hướng và chỉ báo kết nối
          backend. Chưa có project, task, agent, session hay run nào; trang này không hiển thị dữ
          liệu giả.
        </p>
        <p>Các mục sau mới là trang giữ chỗ (chưa triển khai):</p>
        <ul className="placeholder-list">
          {placeholders.map((page) => (
            <li key={page.id}>
              <span className="badge badge--todo">Chưa triển khai</span>{" "}
              {page.label} <span className="muted">({page.moduleId})</span>
            </li>
          ))}
        </ul>
      </section>
    </article>
  );
}
