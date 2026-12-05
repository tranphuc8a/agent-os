type StyleHost = { createElement: Document["createElement"] };

const PATCHED = Symbol.for("agent-os.styleNonce");

/**
 * antd's low-level helpers (rc-table scrollbar measuring, rc-portal scroll lock used by Drawer) inject
 * `<style>` elements without a nonce, which the strict CSP (no 'unsafe-inline') reports and blocks.
 * Our own script owns those elements, so give every `<style>` it creates this page's nonce.
 * Markup injected from elsewhere never passes through here, so the CSP guarantee is unchanged.
 */
export function installStyleNonce(nonce: string, host: StyleHost = document): void {
  const marked = host as StyleHost & { [PATCHED]?: boolean };
  if (marked[PATCHED] === true) return;
  marked[PATCHED] = true;
  const original = host.createElement.bind(host);
  host.createElement = (tagName: string, options?: ElementCreationOptions) => {
    const element = original(tagName, options);
    if (tagName.toLowerCase() === "style") element.nonce = nonce;
    return element;
  };
}
