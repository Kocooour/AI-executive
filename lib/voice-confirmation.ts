/** What a voice transcript asked for waits here for the owner's "ano".
 *
 * A transcript can garble the very word that matters. Only in this process and only in the conversation
 * where the request came; any other message drops it. */
import { createHash } from "node:crypto";
import { foldText } from "./owner-memory";

const WAIT_MS = 10 * 60_000;
/** A late yes is still recognised, so that it can be answered instead of being given to the model. */
const KEEP_MS = 60 * 60_000;
const MAX_WAITING = 20;
const YES = /^ano(?:[\s,.]+(?:prosim|lumi|diky|dekuj[iu]))*[\s.!]*$/;
const keyOf = (conversation: string) => createHash("sha256").update(conversation).digest("hex");

export function createVoiceConfirmation<T>() {
  const waiting = new Map<string, { value: T; scope: string; at: number }>();
  return {
    awaitYes(scope: string, conversation: string, value: T, now = Date.now()): void {
      const key = keyOf(conversation);
      waiting.delete(key);
      waiting.set(key, { value, scope, at: now });
      for (const oldest of waiting.keys()) {
        if (waiting.size <= MAX_WAITING) break;
        waiting.delete(oldest);
      }
    },
    dropWaiting: (): void => waiting.clear(),
    /** What this message confirms, or "late". Whatever the message is, nothing waits afterwards. */
    take(scope: string, conversation: string, message: string, now = Date.now()): { value: T } | "late" | null {
      const key = keyOf(conversation), entry = waiting.get(key);
      waiting.delete(key);
      for (const [other, { at }] of waiting) if (now - at > KEEP_MS) waiting.delete(other);
      if (!entry || entry.scope !== scope || now - entry.at > KEEP_MS || !YES.test(foldText(message.normalize("NFC").trim()))) return null;
      return now - entry.at <= WAIT_MS ? { value: entry.value } : "late";
    },
  };
}
