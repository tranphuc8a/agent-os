import { SearchOutlined } from "@ant-design/icons";
import { Button, Card, Col, Form, Input, Row, Select, Space } from "antd";
import { useEffect, useState } from "react";
import { PROJECT_SEARCH_MAX_LENGTH, projectLifecycleSchema } from "../../../shared/contracts/index.js";
import { EMPTY_FILTERS, type ProjectFilters } from "./projectsApi.js";
import { LIFECYCLE_FILTER_OPTIONS } from "./projectModel.js";

export function isFiltering(filters: ProjectFilters): boolean {
  return filters.q.trim() !== "" || filters.lifecycle !== "all";
}

export function ProjectFilterForm({
  applied,
  onApply,
}: {
  applied: ProjectFilters;
  onApply: (filters: ProjectFilters) => void;
}) {
  const [draft, setDraft] = useState<ProjectFilters>(applied);

  useEffect(() => {
    setDraft(applied);
  }, [applied]);

  return (
    <Card size="small">
      <Form
        layout="vertical"
        role="search"
        aria-label="Tìm và lọc project"
        onFinish={() => {
          onApply({ q: draft.q.trim(), lifecycle: draft.lifecycle });
        }}
      >
        <Row gutter={[16, 0]} align="bottom">
          <Col xs={24} md={11}>
            <Form.Item label="Tìm theo tên hoặc metadata" htmlFor="project-search">
              <Input
                id="project-search"
                type="search"
                autoComplete="off"
                maxLength={PROJECT_SEARCH_MAX_LENGTH}
                value={draft.q}
                onChange={(event) => {
                  setDraft({ ...draft, q: event.target.value });
                }}
              />
            </Form.Item>
          </Col>
          <Col xs={24} md={6}>
            <Form.Item label="Vòng đời" htmlFor="project-lifecycle">
              <Select
                id="project-lifecycle"
                value={draft.lifecycle}
                options={LIFECYCLE_FILTER_OPTIONS.map((option) => ({ value: option.value, label: option.label }))}
                onChange={(value: string) => {
                  const parsed = projectLifecycleSchema.safeParse(value);
                  setDraft({ ...draft, lifecycle: parsed.success ? parsed.data : "all" });
                }}
              />
            </Form.Item>
          </Col>
          <Col xs={24} md={7}>
            <Form.Item>
              <Space wrap>
                <Button type="primary" htmlType="submit" icon={<SearchOutlined aria-hidden />}>
                  Tìm kiếm
                </Button>
                <Button
                  disabled={!isFiltering(applied) && !isFiltering(draft)}
                  onClick={() => {
                    setDraft(EMPTY_FILTERS);
                    onApply(EMPTY_FILTERS);
                  }}
                >
                  Xóa bộ lọc
                </Button>
              </Space>
            </Form.Item>
          </Col>
        </Row>
      </Form>
    </Card>
  );
}
