import { randomUUID } from "node:crypto";

/**
 * Environment variable that tags every process of one session. It is not a secret (the child and anything it
 * starts can read it) but it cannot be guessed, so a process that carries it was started, directly or not, by
 * that session even after it changed its parent, group or session id. It is never logged or put into evidence.
 */
export const SESSION_MARKER_ENV = "AGENT_OS_SESSION_MARKER";

export function newSessionMarker(): string {
  return randomUUID();
}

export function withSessionMarker(env: Readonly<Record<string, string>>, marker: string): Record<string, string> {
  return { ...env, [SESSION_MARKER_ENV]: marker };
}
