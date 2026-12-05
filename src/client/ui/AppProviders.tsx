import { ConfigProvider } from "antd";
import { useMemo, type ReactNode } from "react";
import { readCspNonce } from "./cspNonce.js";
import { viVN } from "./locale.js";
import { installStyleNonce } from "./styleNonce.js";
import { buildTheme } from "./theme.js";
import { usePrefersDark } from "./useMediaQuery.js";
import "./ui.css";

/** Single mount point of the UI library: locale, theme and CSP nonce. */
export function AppProviders({ children, nonce }: { children: ReactNode; nonce?: string | undefined }) {
  const dark = usePrefersDark();
  const theme = useMemo(() => buildTheme(dark), [dark]);
  const cspNonce = nonce ?? (typeof document === "undefined" ? undefined : readCspNonce());
  if (cspNonce !== undefined && typeof document !== "undefined") installStyleNonce(cspNonce);
  return (
    <ConfigProvider
      locale={viVN}
      theme={theme}
      {...(cspNonce === undefined ? {} : { csp: { nonce: cspNonce } })}
    >
      {children}
    </ConfigProvider>
  );
}
