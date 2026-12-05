import {
  ApiOutlined,
  BarChartOutlined,
  CheckSquareOutlined,
  CodeOutlined,
  DashboardOutlined,
  FolderOpenOutlined,
  PlayCircleOutlined,
  RobotOutlined,
  SettingOutlined,
  ToolOutlined,
} from "@ant-design/icons";
import type { ReactNode } from "react";
import type { PageId } from "./navigation.js";

export const NAV_ICONS: Record<PageId, ReactNode> = {
  overview: <DashboardOutlined aria-hidden />,
  projects: <FolderOpenOutlined aria-hidden />,
  tasks: <CheckSquareOutlined aria-hidden />,
  agents: <RobotOutlined aria-hidden />,
  runtimes: <ApiOutlined aria-hidden />,
  sessions: <CodeOutlined aria-hidden />,
  runs: <PlayCircleOutlined aria-hidden />,
  "skills-tools": <ToolOutlined aria-hidden />,
  usage: <BarChartOutlined aria-hidden />,
  settings: <SettingOutlined aria-hidden />,
};
