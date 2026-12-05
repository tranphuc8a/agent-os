import { randomToken, safeEqual } from "./secrets.js";

export const SESSION_COOKIE = "agent_os_session";
export const ABSOLUTE_TTL_MS = 12 * 60 * 60 * 1000;
export const IDLE_TTL_MS = 2 * 60 * 60 * 1000;

export type Session = {
  readonly id: string;
  readonly csrfToken: string;
  readonly createdAt: number;
  readonly expiresAt: number;
  lastSeenAt: number;
};

export type SessionStoreOptions = {
  /** Injectable clock (epoch ms) for tests. */
  now?: () => number;
  absoluteTtlMs?: number;
  idleTtlMs?: number;
};

/**
 * In-memory session store: nothing is persisted, so a restart requires a new bootstrap (ADR 0004).
 * At most one session is active; creating a new one revokes the previous.
 */
export class SessionStore {
  readonly #sessions = new Map<string, Session>();
  readonly #now: () => number;
  readonly absoluteTtlMs: number;
  readonly idleTtlMs: number;

  constructor({ now = Date.now, absoluteTtlMs = ABSOLUTE_TTL_MS, idleTtlMs = IDLE_TTL_MS }: SessionStoreOptions = {}) {
    this.#now = now;
    this.absoluteTtlMs = absoluteTtlMs;
    this.idleTtlMs = idleTtlMs;
  }

  create(): Session {
    this.#sessions.clear();
    const now = this.#now();
    const session: Session = {
      id: randomToken(),
      csrfToken: randomToken(),
      createdAt: now,
      expiresAt: now + this.absoluteTtlMs,
      lastSeenAt: now,
    };
    this.#sessions.set(session.id, session);
    return session;
  }

  /** Returns the live session and refreshes its idle timer, or null (expired sessions are dropped). */
  validate(id: string | undefined): Session | null {
    if (id === undefined || id === "") return null;
    const session = this.#sessions.get(id);
    if (session === undefined) return null;
    const now = this.#now();
    if (now >= session.expiresAt || now - session.lastSeenAt >= this.idleTtlMs) {
      this.#sessions.delete(id);
      return null;
    }
    session.lastSeenAt = now;
    return session;
  }

  /** Constant-time CSRF check against the session's token. */
  checkCsrf(session: Session, candidate: string | undefined): boolean {
    return candidate !== undefined && safeEqual(candidate, session.csrfToken);
  }

  get size(): number {
    return this.#sessions.size;
  }
}

/** Minimal Cookie header parser (avoids a new dependency). First occurrence of the name wins. */
export function readCookie(header: string | undefined, name: string): string | undefined {
  if (header === undefined) return undefined;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return undefined;
}

/** Session cookie. No `Secure`: the app is plain-http loopback and browsers would drop it. */
export function sessionCookie(session: Session, now: number): string {
  const maxAge = Math.max(0, Math.floor((session.expiresAt - now) / 1000));
  return `${SESSION_COOKIE}=${session.id}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}`;
}

export function clearedSessionCookie(): string {
  return `${SESSION_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`;
}
