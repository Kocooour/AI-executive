/** #582: a memory command from a voice transcript waits here for the owner's "ano".
 *
 * A transcript can garble the very word that matters, and forgetting cannot be undone. Only in this
 * process and only in the conversation where the command came; any other message drops it. */
import { createHash } from "node:crypto";
import { foldText } from "./owner-memory";

const WAIT_MS = 10 * 60_000;
const MAX_WAITING = 20;
const YES = /^ano(?:[\s,.]+(?:prosim|lumi|diky|dekuj[iu]))*[\s.!]*$/;

const waiting = new Map<string, { command: string; scope: string; at: number }>();
const keyOf = (conversation: string) => createHash("sha256").update(conversation).digest("hex");

export function awaitYes(scope: string, conversation: string, command: string, now = Date.now()): void {
  const key = keyOf(conversation);
  waiting.delete(key);
  waiting.set(key, { command, scope, at: now });
  for (const oldest of waiting.keys()) {
    if (waiting.size <= MAX_WAITING) break;
    waiting.delete(oldest);
  }
}

/** The memory has been switched off. */
export const dropWaiting = (): void => waiting.clear();

/** The command that this message confirms. Whatever the message is, nothing waits afterwards. */
export function takeConfirmed(scope: string, conversation: string, message: string, now = Date.now()): string | null {
  const key = keyOf(conversation), entry = waiting.get(key);
  waiting.delete(key);
  for (const [other, { at }] of waiting) if (now - at > WAIT_MS) waiting.delete(other);
  return entry && entry.scope === scope && now - entry.at <= WAIT_MS && YES.test(foldText(message.normalize("NFC").trim()))
    ? entry.command : null;
}
