import { createHash } from "node:crypto";

/**
 * Canonical JSON: like JSON.stringify but object keys are sorted (by UTF-16 code unit, recursively),
 * so two structurally equal values always serialize to the same string regardless of key order.
 * `undefined` properties are omitted and `undefined`/functions in arrays become null (same as
 * JSON.stringify). Input must be JSON data (a validated payload); cycles throw.
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value, new Set()));
}

function sortKeys(value: unknown, ancestors: Set<object>): unknown {
  if (typeof value !== "object" || value === null) return value;
  if (ancestors.has(value)) throw new TypeError("cannot canonicalize a cyclic value");
  const toJson = (value as { toJSON?: unknown }).toJSON;
  if (typeof toJson === "function") return sortKeys((toJson as () => unknown).call(value), ancestors);
  ancestors.add(value);
  try {
    if (Array.isArray(value)) return value.map((item) => sortKeys(item, ancestors));
    // Null prototype: an own "__proto__" key (JSON.parse allows it) must stay a plain property.
    const sorted: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    for (const key of Object.keys(value).sort()) {
      sorted[key] = sortKeys((value as Record<string, unknown>)[key], ancestors);
    }
    return sorted;
  } finally {
    ancestors.delete(value);
  }
}

/** sha256 (hex) of the canonical JSON of `value`. */
export function payloadHashOf(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}
