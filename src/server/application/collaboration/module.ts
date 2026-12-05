import { COLLABORATION_DELIVERY_TIMEOUT_MS } from "../../../shared/contracts/index.js";
import type { UnitOfWorkDeps } from "../unitOfWork.js";
import { createCollaborationService, type CollaborationService } from "./messageService.js";
import { runLookupUnavailable, type MessageTransportPort, type RunLookupPort } from "./ports.js";
import { TransportDispatcher } from "./transportDispatcher.js";

/** Tunables the container accepts. There is no transport and no run lookup by default; tests inject fakes. */
export type CollaborationModuleOptions = {
  clock?: () => number;
  runLookup?: RunLookupPort;
  transport?: MessageTransportPort;
  deliveryTimeoutMs?: number;
  onError?: (error: unknown) => void;
};

export type CollaborationModule = {
  service: CollaborationService;
  /** Present only when a transport was supplied. */
  dispatcher: TransportDispatcher | undefined;
  /** Detaches from the bus; call (or shutdown()) before the database closes. */
  detach(): void;
};

/** Builds MOD-06: the service the commands use and, only with a transport, the dispatcher subscribed to the bus. */
export function createCollaborationModule(
  uow: UnitOfWorkDeps,
  options: CollaborationModuleOptions = {},
): CollaborationModule {
  const service = createCollaborationService({ runLookup: options.runLookup ?? runLookupUnavailable });
  const dispatcher =
    options.transport === undefined
      ? undefined
      : new TransportDispatcher({
          uow,
          transport: options.transport,
          clock: options.clock ?? Date.now,
          timeoutMs: options.deliveryTimeoutMs ?? COLLABORATION_DELIVERY_TIMEOUT_MS,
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
