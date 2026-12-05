import { Button, Drawer, Space } from "antd";
import type { AgentConfig, Project, RuntimeDescriptor, TaskView } from "../../../shared/contracts/index.js";
import { useIsMd } from "../../ui/useMediaQuery.js";
import { useRemote } from "../projects/useRemote.js";
import { CREATE_FORM_ID, CreateSessionForm, type Loadable } from "./CreateSessionForm.js";
import type { CreateErrors, CreateValues } from "./createForm.js";
import type { SessionsApi } from "./sessionsApi.js";
import { selectableRuntimes } from "./sessionsView.js";

export type CreateSessionDrawerProps = {
  open: boolean;
  api: SessionsApi;
  values: CreateValues;
  errors: CreateErrors;
  submitError: string | undefined;
  busy: boolean;
  runtimes: Loadable<RuntimeDescriptor[]>;
  projects: Loadable<Project[]>;
  agents: readonly AgentConfig[];
  onChange: (values: CreateValues) => void;
  onSubmit: () => void;
  onClose: () => void;
  onRetryRuntimes: () => void;
};

const NO_TASKS = { ok: true as const, data: [] as TaskView[], evidence: [] };

/** Drawer around the creation form: full width on phones, a side panel from md up. The typed values live in the page, so closing never loses them. */
export function CreateSessionDrawer({
  open,
  api,
  values,
  errors,
  submitError,
  busy,
  runtimes,
  projects,
  agents,
  onChange,
  onSubmit,
  onClose,
  onRetryRuntimes,
}: CreateSessionDrawerProps) {
  const wide = useIsMd();
  const tasks = useRemote<TaskView[]>(
    (signal) => (values.projectId === "" ? Promise.resolve(NO_TASKS) : api.listTasks(values.projectId, signal)),
    `create-tasks:${values.projectId}`,
    0,
  );
  const hasReady = runtimes.data !== null && selectableRuntimes(runtimes.data).length > 0;
  return (
    <Drawer
      open={open}
      title="Tạo phiên làm việc"
      placement="right"
      size={wide ? 520 : "100%"}
      onClose={onClose}
      destroyOnHidden={false}
      footer={
        <Space wrap>
          <Button onClick={onClose}>Đóng</Button>
          {hasReady ? (
            <Button type="primary" htmlType="submit" form={CREATE_FORM_ID} loading={busy}>
              Tạo phiên
            </Button>
          ) : null}
        </Space>
      }
    >
      <CreateSessionForm
        values={values}
        onChange={onChange}
        errors={errors}
        runtimes={runtimes}
        projects={projects}
        agents={agents}
        tasks={tasks.state}
        submitError={submitError}
        onSubmit={onSubmit}
        onRetryRuntimes={onRetryRuntimes}
      />
    </Drawer>
  );
}
