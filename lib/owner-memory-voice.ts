/** #582: a memory command from a voice transcript waits for the owner's "ano"; forgetting cannot be undone. */
import { createVoiceConfirmation } from "./voice-confirmation";

const commands = createVoiceConfirmation<string>();

export const awaitYes = commands.awaitYes;
/** The memory has been switched off. */
export const dropWaiting = commands.dropWaiting;

/** The command that this message confirms. Whatever the message is, nothing waits afterwards. */
export function takeConfirmed(scope: string, conversation: string, message: string, now = Date.now()): string | null {
  const taken = commands.take(scope, conversation, message, now);
  return taken && taken !== "late" ? taken.value : null;
}
