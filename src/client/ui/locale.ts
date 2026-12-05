import type { Locale } from "antd/es/locale/index.js";
import viVNModule from "antd/es/locale/vi_VN.js";

/**
 * antd ships its ES locale files without a `type: module` marker, so TypeScript (NodeNext) types the
 * default import as a namespace while bundlers resolve it to the Locale itself. Accept both.
 */
function unwrap(moduleValue: unknown): Locale {
  const inner = (moduleValue as { default?: Locale }).default;
  return inner ?? (moduleValue as Locale);
}

export const viVN: Locale = unwrap(viVNModule);
