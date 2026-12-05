import { theme as antdTheme, type ThemeConfig } from "antd";

/**
 * The one place that decides how the UI looks (ADR 0011). Calm blue on neutral grey, 14 px base,
 * default (middle) control height of 32 px: compact would drop targets to 24 px, too small for touch.
 */
const FONT_FAMILY =
  'system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans", "Helvetica Neue", Arial, sans-serif';

const base: ThemeConfig = {
  cssVar: { key: "agent-os" },
  hashed: false,
  token: {
    colorPrimary: "#1f55c0",
    colorInfo: "#1f55c0",
    borderRadius: 6,
    fontSize: 14,
    fontFamily: FONT_FAMILY,
    controlHeight: 32,
    wireframe: false,
  },
  components: {
    Menu: { itemHeight: 38, itemMarginInline: 8, itemBorderRadius: 6 },
    Card: { bodyPadding: 16, headerPadding: 16 },
    Table: { cellPaddingBlockSM: 8, cellPaddingInlineSM: 12 },
  },
};

export function buildTheme(dark: boolean): ThemeConfig {
  const surface = dark ? "#141414" : "#ffffff";
  return {
    ...base,
    components: {
      ...base.components,
      Layout: {
        siderBg: surface,
        triggerBg: surface,
        triggerColor: dark ? "#d9d9d9" : "#595959",
        triggerHeight: 40,
      },
    },
    algorithm: dark ? antdTheme.darkAlgorithm : antdTheme.defaultAlgorithm,
    token: {
      ...base.token,
      ...(dark ? { colorPrimary: "#2f6fe4", colorInfo: "#2f6fe4" } : {}),
    },
  };
}
