const COMBINING_MARKS = /\p{M}/gu;

/** Lower-case, NFD without combining marks, and đ -> d, so "du an" finds "Dự án". */
export function foldForSearch(value: string): string {
  return value
    .normalize("NFD")
    .replace(COMBINING_MARKS, "")
    .replaceAll("đ", "d")
    .replaceAll("Đ", "d")
    .toLowerCase();
}

function collectText(value: unknown, into: string[], depth: number): void {
  if (depth > 12) return;
  if (typeof value === "string") into.push(value);
  else if (typeof value === "number" || typeof value === "boolean") into.push(String(value));
  else if (Array.isArray(value)) for (const item of value) collectText(item, into, depth + 1);
  else if (typeof value === "object" && value !== null) {
    for (const [key, item] of Object.entries(value)) {
      into.push(key);
      collectText(item, into, depth + 1);
    }
  }
}

/** Text stored next to a project for substring search over its name and metadata (keys and values). */
export function buildSearchText(name: string, metadata: Record<string, unknown>): string {
  const parts = [name];
  collectText(metadata, parts, 0);
  return foldForSearch(parts.join("\n"));
}

/** Search terms: folded, split on whitespace; a project matches when it contains every term. */
export function searchTerms(query: string): string[] {
  return foldForSearch(query)
    .split(/\s+/)
    .filter((term) => term !== "");
}

/** Strictly increasing `updatedAt` (millisecond ISO) so optimistic concurrency never sees two equal values. */
export function nextUpdatedAt(previous: string, now: string): string {
  const previousMs = Date.parse(previous);
  const nowMs = Date.parse(now);
  return nowMs > previousMs ? now : new Date(previousMs + 1).toISOString();
}
