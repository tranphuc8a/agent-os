import { MenuOutlined } from "@ant-design/icons";
import { Button, Drawer, Layout } from "antd";
import { Suspense, useEffect, useRef, useState } from "react";
import { Outlet, useLocation } from "react-router-dom";
import { ConnectionBadge } from "../features/connection/ConnectionStatus.js";
import { useBackendStatus } from "../features/connection/useBackendStatus.js";
import type { ConnectionState } from "../features/connection/connectionState.js";
import type { EventStreamSnapshot } from "../features/events/eventStreamController.js";
import { EventStreamBadge } from "../features/events/EventStreamStatus.js";
import { useEventStream } from "../features/events/useEventStream.js";
import { SessionBadge, SessionBanner } from "../features/session/SessionStatus.js";
import { useSessionStatus } from "../features/session/useSessionStatus.js";
import { LoadingBlock } from "../ui/LoadingBlock.js";
import { useIsLg } from "../ui/useMediaQuery.js";
import { NavMenu } from "./NavMenu.js";
import { APP_NAME, documentTitleFor, findPageByPath } from "./navigation.js";

/** Shared state handed to pages through the router outlet. */
export type ShellContext = {
  connection: ConnectionState;
  stream: EventStreamSnapshot;
};

const MAIN_ID = "main-content";
const DRAWER_ID = "app-nav-drawer";

export function AppLayout() {
  const connection = useBackendStatus();
  // The one and only event stream of the app; pages read it through the outlet context.
  const stream = useEventStream();
  const session = useSessionStatus();
  const { pathname } = useLocation();
  const desktop = useIsLg();
  const [collapsed, setCollapsed] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const mainRef = useRef<HTMLElement>(null);
  const firstRender = useRef(true);

  useEffect(() => {
    document.title = documentTitleFor(findPageByPath(pathname));
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    // Move focus to the new page content so keyboard and screen-reader users notice the change.
    mainRef.current?.focus();
  }, [pathname]);

  useEffect(() => {
    if (desktop) setDrawerOpen(false);
  }, [desktop]);

  return (
    <Layout hasSider={desktop} className="app-shell">
      <a className="app-skip-link" href={`#${MAIN_ID}`}>Bỏ qua điều hướng, tới nội dung chính</a>
      {desktop ? (
        <Layout.Sider
          className="app-sider"
          width={232}
          collapsedWidth={64}
          collapsible
          collapsed={collapsed}
          onCollapse={setCollapsed}
          aria-label="Thanh bên"
        >
          <div className="app-brand">
            <span className="app-brand__text">{collapsed ? "AO" : APP_NAME}</span>
          </div>
          <NavMenu pathname={pathname} />
        </Layout.Sider>
      ) : (
        <Drawer
          id={DRAWER_ID}
          title={APP_NAME}
          placement="left"
          size={280}
          open={drawerOpen}
          onClose={() => { setDrawerOpen(false); }}
          styles={{ body: { padding: 0 } }}
        >
          <NavMenu pathname={pathname} onNavigate={() => { setDrawerOpen(false); }} />
        </Drawer>
      )}
      <Layout>
        <header className="app-header">
          {desktop ? null : (
            <Button
              type="text"
              icon={<MenuOutlined aria-hidden />}
              aria-label="Mở menu điều hướng"
              aria-haspopup="dialog"
              aria-expanded={drawerOpen}
              aria-controls={DRAWER_ID}
              onClick={() => { setDrawerOpen(true); }}
            />
          )}
          {desktop ? null : <p className="app-header__brand">{APP_NAME}</p>}
          <div className="app-header__status">
            <ConnectionBadge state={connection} />
            <EventStreamBadge status={stream.status} />
            <SessionBadge state={session} />
          </div>
        </header>
        <main id={MAIN_ID} className="app-main" ref={mainRef} tabIndex={-1}>
          <div className="app-content">
            <SessionBanner state={session} />
            <Suspense fallback={<LoadingBlock label="Đang tải trang…" />}>
              <Outlet context={{ connection, stream } satisfies ShellContext} />
            </Suspense>
          </div>
        </main>
      </Layout>
    </Layout>
  );
}
