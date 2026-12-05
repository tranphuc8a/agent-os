import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/** 256-bit random value, URL/cookie/header safe (base64url, no padding). */
export function randomToken(): string {
  return randomBytes(32).toString("base64url");
}

/**
 * Constant-time string comparison that is also length-safe: both inputs are hashed to a fixed
 * width first, so `timingSafeEqual` never throws on a length mismatch and the comparison time
 * does not depend on where (or whether) the inputs differ.
 */
export function safeEqual(a: string, b: string): boolean {
  const ha = createHash("sha256").update(a).digest();
  const hb = createHash("sha256").update(b).digest();
  return timingSafeEqual(ha, hb);
}
