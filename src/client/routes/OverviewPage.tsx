import { Col, Row, Space } from "antd";
import { useOutletContext } from "react-router-dom";
import type { ShellContext } from "../app/AppLayout.js";
import { PAGES } from "../app/navigation.js";
import {
  ConnectionBadge,
  ConnectionDetail,
  LastCheckText,
} from "../features/connection/ConnectionStatus.js";
import { DiagnosticsCard } from "../features/diagnostics/DiagnosticsCard.js";
import { RecentEventsCard } from "../features/events/RecentEventsCard.js";
import { PageHeader } from "../ui/PageHeader.js";
import { SectionCard } from "../ui/SectionCard.js";
import { StatusTag } from "../ui/StatusTag.js";

export function OverviewPage() {
  const { connection, stream } = useOutletContext<ShellContext>();
  const placeholders = PAGES.filter((page) => page.placeholder);

  return (
    <article>
      <PageHeader
        title="Tổng quan"
        description="Tình trạng kết nối và hoạt động gần đây, lấy từ dữ liệu thật của backend."
      />
      <Row gutter={[16, 16]}>
        <Col xs={24} lg={12}>
          <SectionCard title="Kết nối backend">
            <Space orientation="vertical" size={8}>
              <ConnectionBadge state={connection} />
              <span>
                <ConnectionDetail state={connection} />
              </span>
              <span className="ui-muted">
                <LastCheckText state={connection} />
              </span>
            </Space>
          </SectionCard>
        </Col>
        <Col xs={24} lg={12}>
          <DiagnosticsCard />
        </Col>
        <Col xs={24}>
          <RecentEventsCard stream={stream} />
        </Col>
        <Col xs={24}>
          <SectionCard title="Trạng thái dự án">
            <p>
              <strong>Phase 0 — demo D0:</strong> khung giao diện, điều hướng và chỉ báo kết nối
              backend. Chưa có project, task, agent, session hay run nào; trang này không hiển thị
              dữ liệu giả.
            </p>
            <p className="ui-muted">Các mục sau mới là trang giữ chỗ (chưa triển khai):</p>
            <ul className="ui-plain-list">
              {placeholders.map((page) => (
                <li key={page.id}>
                  <Space wrap size={[8, 4]}>
                    <StatusTag tone="neutral" label="Chưa triển khai" />
                    <span>{page.label}</span>
                    <span className="ui-muted">({page.moduleId})</span>
                  </Space>
                </li>
              ))}
            </ul>
          </SectionCard>
        </Col>
      </Row>
    </article>
  );
}
