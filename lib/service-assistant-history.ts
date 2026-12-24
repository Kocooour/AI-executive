/** Short memory of the service conversation, so that "a za dopravu?" makes sense.
 *
 * Kept only in this process: never written to disk or logged, gone after a restart.
 * The route answers one conversation, the instance owner's, and the caller cannot send
 * or read history. A change of `scope` (owner, store, sign-in epoch, areas) forgets it all.
 */
import type { LocalAIMessage } from "./server-ai-provider";

export interface Exchange {
  question: string;
  answer: string;
  at: Date;
}

const MAX_EXCHANGES = 5;
const MAX_CHARACTERS = 8000;
const IDLE_MS = 60 * 60_000;

let scope = "";
let exchanges: Exchange[] = [];

/** Earlier exchanges, oldest first. An hour without a message starts a new conversation. */
export function recallExchanges(currentScope: string, now: Date): readonly Exchange[] {
  const last = exchanges.at(-1);
  if (scope !== currentScope || (last && now.getTime() - last.at.getTime() > IDLE_MS)) exchanges = [];
  scope = currentScope;
  return [...exchanges];
}

export function rememberExchange(currentScope: string, exchange: Exchange): void {
  if (scope !== currentScope) return;
  exchanges.push(exchange);
  // Two overlapping requests may finish in the other order than they were asked.
  exchanges.sort((a, b) => a.at.getTime() - b.at.getTime());
  const size = () => exchanges.reduce((sum, item) => sum + item.question.length + item.answer.length, 0);
  while (exchanges.length > MAX_EXCHANGES || size() > MAX_CHARACTERS) exchanges.shift();
}

export function asMessages(earlier: readonly Exchange[]): LocalAIMessage[] {
  return earlier.flatMap(({ question, answer }): LocalAIMessage[] => [
    { role: "user", content: question },
    { role: "assistant", content: answer },
  ]);
}
