import { useEffect, useRef } from "react";
import { NavLink, Outlet, useLocation } from "react-router-dom";
import {
  ConnectionBadge,
  LastCheckText,
} from "../features/connection/ConnectionStatus.js";
import { useBackendStatus } from "../features/connection/useBackendStatus.js";
import { APP_NAME, documentTitleFor, findPageByPath, PAGES } from "./navigation.js";

const MAIN_ID = "main-content";

export function AppLayout() {
  const connection = useBackendStatus();
  const { pathname } = useLocation();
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

  return (
    <div className="shell">
      <a className="skip-link" href={`#${MAIN_ID}`}>Bỏ qua điều hướng, tới nội dung chính</a>
      <header className="shell__header">
        <p className="brand">{APP_NAME}</p>
        <div className="shell__status">
          <ConnectionBadge state={connection} />
          <LastCheckText state={connection} />
        </div>
      </header>
      <nav className="shell__nav" aria-label="Điều hướng chính">
        <ul className="nav-list">
          {PAGES.map((page) => (
            <li key={page.id}>
              <NavLink to={page.path} end className="nav-link">
                {page.label}
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>
      <main id={MAIN_ID} className="shell__main" ref={mainRef} tabIndex={-1}>
        <Outlet context={connection} />
      </main>
    </div>
  );
}
