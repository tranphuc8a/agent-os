import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

/** Token in the built index.html replaced with the per-response nonce (see src/client/index.html). */
export const CSP_NONCE_PLACEHOLDER = "__CSP_NONCE__";

/** 128-bit random value, base64url (no padding): valid inside a CSP `'nonce-…'` source. */
export function createCspNonce(): string {
  return randomBytes(16).toString("base64url");
}

const BASE_DIRECTIVES = ["frame-ancestors 'none'", "base-uri 'none'", "object-src 'none'"];

/** CSP for responses that carry no markup (API, assets, redirects): nothing inline at all. */
export const STATIC_CSP = ["default-src 'self'", ...BASE_DIRECTIVES].join("; ");

/**
 * CSP for the SPA shell. Scripts stay `'self'`; only <style> elements created by the UI library
 * with this response's nonce are allowed (ADR 0011). No `'unsafe-inline'`.
 */
export function indexCsp(nonce: string): string {
  return ["default-src 'self'", `style-src 'self' 'nonce-${nonce}'`, ...BASE_DIRECTIVES].join("; ");
}

export type RenderedIndex = { html: string; csp: string };

/** Reads the built index.html and binds it (and its CSP) to a fresh nonce. */
export async function renderIndex(clientDir: string): Promise<RenderedIndex> {
  const template = await readFile(join(clientDir, "index.html"), "utf8");
  const nonce = createCspNonce();
  return { html: template.replaceAll(CSP_NONCE_PLACEHOLDER, nonce), csp: indexCsp(nonce) };
}
