/** Short memory of the service conversation, so that "a za dopravu?" makes sense.
 *
 * Kept only in this process: never written to disk or logged, gone after a restart.
 * The route answers one conversation, the instance owner's, and the caller cannot send
 * or read history. A change of `scope` (owner, store, sign-in epoch, areas) forgets it all.
 */
import type { LocalToolMessage, ToolUse } from "./server-ai-provider";

export interface Exchange {
  question: string;
  answer: string;
  at: Date;
  toolCalls?: readonly ToolUse[];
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
  const size = () => exchanges.reduce((sum, item) => sum + item.question.length + item.answer.length +
    (item.toolCalls ?? []).reduce((length, call) => length + call.name.length + call.arguments.length, 0), 0);
  while (exchanges.length > MAX_EXCHANGES || size() > MAX_CHARACTERS) exchanges.shift();
}

/** The conversation for the model. An answer that came from a tool is shown with its call, but without the
 * old result: seeing only the answer, the model imitates it and makes up the next amount. */
export function asMessages(earlier: readonly Exchange[]): LocalToolMessage[] {
  return earlier.flatMap(({ question, answer, toolCalls = [] }, index): LocalToolMessage[] => {
    const calls = toolCalls.map((call, n) => ({ id: `earlier-${index}-${n}`, type: "function" as const, function: { ...call } }));
    return [
      { role: "user", content: question },
      ...(calls.length ? [{ role: "assistant" as const, content: null, tool_calls: calls }] : []),
      ...calls.map(({ id }) => ({ role: "tool" as const, tool_call_id: id, content: "(starší výsledek už není k dispozici)" })),
      { role: "assistant", content: answer },
    ];
  });
}
