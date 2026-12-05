import { z } from "zod";

/** Payload of GET /api/session: the per-session CSRF token and when the session ends (absolute expiry). */
export const sessionInfoSchema = z.object({
  csrfToken: z.string().min(1),
  expiresAt: z.iso.datetime(),
});

export type SessionInfo = z.infer<typeof sessionInfoSchema>;
