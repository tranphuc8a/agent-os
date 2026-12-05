import { Menu, Tag, type MenuProps } from "antd";
import { NavLink, useNavigate } from "react-router-dom";
import { NAV_ICONS } from "./navigationIcons.js";
import { findPageByPath, PAGES } from "./navigation.js";

const ITEMS: NonNullable<MenuProps["items"]> = PAGES.map((page) => ({
  key: page.id,
  icon: NAV_ICONS[page.id],
  label: (
    <NavLink to={page.path} end className="app-nav-link">
      <span>{page.label}</span>
      {page.placeholder ? <Tag className="ui-status-tag ui-status-tag--neutral">Chưa có</Tag> : null}
    </NavLink>
  ),
}));

/** Primary navigation (UX-001): one `<nav>` landmark, used by the desktop sider and the mobile drawer. */
export function NavMenu({ pathname, onNavigate }: { pathname: string; onNavigate?: () => void }) {
  const navigate = useNavigate();
  const current = findPageByPath(pathname);
  return (
    <nav aria-label="Điều hướng chính">
      <Menu
        mode="inline"
        items={ITEMS}
        selectedKeys={current === undefined ? [] : [current.id]}
        onClick={({ key, domEvent }) => {
          // Pointer clicks on the anchor are handled by the router link; keyboard activation and
          // clicks on the item padding are not, so route them here.
          const target = domEvent.target;
          if (!(target instanceof Element && target.closest("a") !== null)) {
            const page = PAGES.find((candidate) => candidate.id === key);
            if (page !== undefined) void navigate(page.path);
          }
          onNavigate?.();
        }}
      />
    </nav>
  );
}
