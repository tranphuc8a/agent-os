import { z } from "zod";

export type DomainEvent<T> = {
  eventId: string;
  entityType: string;
  entityId: string;
  eventType: string;
  occurredAt: string;
  source: string;
  correlationId: string;
  sequence?: number;
  payload: T;
};

export function domainEventSchema<P extends z.ZodType>(payload: P) {
  return z.object({
    eventId: z.string().min(1),
    entityType: z.string(),
    entityId: z.uuid(),
    eventType: z.string(),
    occurredAt: z.iso.datetime(),
    source: z.string(),
    correlationId: z.uuid(),
    // docs/design/contracts.md says `number`; stricter here: non-negative integer.
    sequence: z.number().int().nonnegative().optional(),
    payload,
  });
}
