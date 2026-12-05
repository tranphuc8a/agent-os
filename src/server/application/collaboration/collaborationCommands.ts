import {
  COLLABORATION_ERROR_CODES,
  COLLABORATION_EVENT_TYPES,
  COLLABORATION_HANDOFF_CREATE,
  COLLABORATION_HANDOFF_DELIVER,
  COLLABORATION_MESSAGE_CREATE,
  COLLABORATION_USER_ID,
  createHandoffInputSchema,
  createMessageInputSchema,
  deliverHandoffInputSchema,
  type HandoffDetail,
  type MessageRecord,
} from "../../../shared/contracts/index.js";
import { stateOfHandoff } from "../../domain/collaboration/transportState.js";
import { findHandoff, findMessage, findSupersedingHandoffId } from "../../infrastructure/sqlite/collaborationRepository.js";
import { defineCommand, type Command, type CommandOutcome } from "../commands.js";
import { appendCollaborationEvent, collaborationFailure } from "./collaborationSupport.js";
import { currentTransportState, loadHandoffDetail } from "./collaborationViews.js";
import type { CollaborationService } from "./messageService.js";
import { requestDeliveryAttempt } from "./transportEvidence.js";

export type CollaborationCommandDeps = { service: CollaborationService };

/**
 * The browser operations of MOD-06. Every one of them speaks as the local user: the agent path of the service
 * (`recordFromAgent`) is deliberately not reachable from here.
 */
export function createCollaborationCommands({ service }: CollaborationCommandDeps): Command[] {
  const createMessage = defineCommand({
    name: COLLABORATION_MESSAGE_CREATE,
    payloadSchema: createMessageInputSchema,
    handler: (tx, input, ctx): CommandOutcome<MessageRecord> => service.createFromUser(tx, ctx, input),
  });

  const createHandoff = defineCommand({
    name: COLLABORATION_HANDOFF_CREATE,
    payloadSchema: createHandoffInputSchema,
    handler: (tx, input, ctx): CommandOutcome<HandoffDetail> => service.createHandoffFromUser(tx, ctx, input),
  });

  /**
   * Asks for another delivery attempt. It never claims delivery: the handoff becomes `delivered` only when the
   * recipient's receipt is recorded as transport evidence. Refused while the latest attempt is still in flight
   * (nothing is duplicated) and once the handoff is delivered or superseded.
   */
  const deliverHandoff = defineCommand({
    name: COLLABORATION_HANDOFF_DELIVER,
    payloadSchema: deliverHandoffInputSchema,
    handler: (tx, input, ctx): CommandOutcome<HandoffDetail> => {
      const handoff = findHandoff(tx.db, input.handoffId);
      if (handoff === undefined) {
        return collaborationFailure(COLLABORATION_ERROR_CODES.handoffNotFound, "Handoff not found", input.handoffId);
      }
      const state = stateOfHandoff(
        currentTransportState(tx.db, handoff.messageId),
        findSupersedingHandoffId(tx.db, handoff.handoffId),
      );
      if (state === "delivered" || state === "superseded") {
        return collaborationFailure(
          COLLABORATION_ERROR_CODES.handoffNotDeliverable,
          `A ${state} handoff cannot be delivered again`,
          handoff.handoffId,
        );
      }
      const recipient = findMessage(tx.db, handoff.messageId)?.recipientKind;
      const attempt = requestDeliveryAttempt(
        tx,
        ctx,
        handoff.messageId,
        COLLABORATION_USER_ID,
        recipient === undefined ? undefined : service.unroutableReason(recipient),
      );
      if (!attempt.ok) return attempt;
      appendCollaborationEvent(tx, ctx, "handoff", handoff.handoffId, COLLABORATION_EVENT_TYPES.handoffDeliveryRequested, {
        handoffId: handoff.handoffId,
        messageId: handoff.messageId,
        attempt: attempt.data.attempt,
      });
      const detail = loadHandoffDetail(tx.db, handoff);
      if (detail === undefined) throw new Error("handoff vanished inside its own transaction");
      return { data: detail };
    },
  });

  return [createMessage, createHandoff, deliverHandoff];
}
