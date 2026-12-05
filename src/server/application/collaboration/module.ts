import {
  COLLABORATION_DELIVERY_TIMEOUT_MS,
  COLLABORATION_REASON_NO_TRANSPORT,
  COLLABORATION_REASON_RECIPIENT_NOT_AGENT,
} from "../../../shared/contracts/index.js";
import type { UnitOfWorkDeps } from "../unitOfWork.js";
import { sweepUnansweredAttempts } from "./deliverySweep.js";
import { createCollaborationService, type CollaborationService } from "./messageService.js";
import { runLookupUnavailable, type DeliveryRouting, type MessageTransportPort, type RunLookupPort } from "./ports.js";
import { TransportDispatcher } from "./transportDispatcher.js";

/** Tunables the container accepts. There is no transport and no run lookup by default; tests inject fakes. */
export type CollaborationModuleOptions = {
  clock?: () => number;
  runLookup?: RunLookupPort;
  transport?: MessageTransportPort;
  deliveryTimeoutMs?: number;
  /** How long a handed-over attempt may stay unanswered before the sweep closes it (`timed_out`). */
  queuedStaleMs?: number;
  sweepIntervalMs?: number;
  onError?: (error: unknown) => void;
};

export type CollaborationModule = {
  service: CollaborationService;
  /** Present only when a transport was supplied. */
  dispatcher: TransportDispatcher | undefined;
  /** Detaches from the bus and stops every timer; call (or shutdown()) before the database closes. */
  detach(): void;
};

/**
 * Builds MOD-06: the service the commands use and, only with a transport, the dispatcher subscribed to the bus.
 * At start every attempt the previous process left in flight (handed to a transport, or stored with a route but never
 * handed over) is closed with a `timed_out` row (`restart`), so no attempt stays `queued` for ever.
 */
export function createCollaborationModule(
  uow: UnitOfWorkDeps,
  options: CollaborationModuleOptions = {},
): CollaborationModule {
  const clock = options.clock ?? Date.now;
  const routing: DeliveryRouting = (kind) =>
    options.transport === undefined
      ? COLLABORATION_REASON_NO_TRANSPORT
      : kind === "agent"
        ? undefined
        : COLLABORATION_REASON_RECIPIENT_NOT_AGENT;
  const service = createCollaborationService({ runLookup: options.runLookup ?? runLookupUnavailable, routing });
  sweepUnansweredAttempts(uow, {
    now: clock,
    cutoffMs: clock(),
    reasonCode: "restart",
    ...(options.onError === undefined ? {} : { onError: options.onError }),
  });
  const dispatcher =
    options.transport === undefined
      ? undefined
      : new TransportDispatcher({
          uow,
          transport: options.transport,
          clock,
          timeoutMs: options.deliveryTimeoutMs ?? COLLABORATION_DELIVERY_TIMEOUT_MS,
          ...(options.queuedStaleMs === undefined ? {} : { staleMs: options.queuedStaleMs }),
          ...(options.sweepIntervalMs === undefined ? {} : { sweepIntervalMs: options.sweepIntervalMs }),
          ...(options.onError === undefined ? {} : { onError: options.onError }),
        });
  const detachBus = dispatcher?.attach();
  return {
    service,
    dispatcher,
    detach: () => {
      detachBus?.();
      dispatcher?.dispose();
    },
  };
}
