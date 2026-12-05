import { randomToken, safeEqual } from "./secrets.js";

export const BOOTSTRAP_ENV = "AGENT_OS_BOOTSTRAP_TOKEN";
/** Tokens from the environment shorter than this are rejected (a 256-bit base64url token is 43 chars). */
const MIN_ENV_TOKEN_LENGTH = 32;

/**
 * Single-use bootstrap token (ADR 0004). Only a *correct* token is consumed: a wrong guess leaves
 * the real token usable, so a local process cannot burn it by sending garbage.
 */
export class BootstrapToken {
  #value: string | null;

  constructor(value: string) {
    this.#value = value;
  }

  /** Validates and, on success, invalidates the token. Wrong, empty or reused candidates return false. */
  consume(candidate: string): boolean {
    const current = this.#value;
    if (current === null) return false;
    if (!safeEqual(candidate, current)) return false;
    this.#value = null;
    return true;
  }

  get active(): boolean {
    return this.#value !== null;
  }

  /** Only used to print the launch URL once; never log this through the request logger. */
  reveal(): string | null {
    return this.#value;
  }
}

export type ResolvedBootstrap = { token: BootstrapToken; generated: boolean };

/**
 * Uses the token supplied by the launcher (explicit option or env) when it is long enough,
 * otherwise generates a fresh one and flags it so the server can print the launch URL itself.
 */
export function resolveBootstrapToken(supplied: string | undefined): ResolvedBootstrap {
  const candidate = supplied?.trim();
  if (candidate !== undefined && candidate.length >= MIN_ENV_TOKEN_LENGTH) {
    return { token: new BootstrapToken(candidate), generated: false };
  }
  return { token: new BootstrapToken(randomToken()), generated: true };
}
