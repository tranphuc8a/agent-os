const PLACEHOLDER = "__CSP_NONCE__";

type MetaReader = { querySelector(selectors: string): { getAttribute(name: string): string | null } | null };

/**
 * Style nonce the server put in `<meta name="csp-nonce">` for this page load. Undefined under the
 * Vite dev server, where the placeholder is never replaced and no CSP is enforced.
 */
export function readCspNonce(doc: MetaReader = document): string | undefined {
  const value = doc.querySelector('meta[name="csp-nonce"]')?.getAttribute("content")?.trim();
  return value === undefined || value === "" || value === PLACEHOLDER ? undefined : value;
}
