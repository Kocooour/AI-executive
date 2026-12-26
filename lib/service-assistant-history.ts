/** Short memory of the service conversations, so that "a za dopravu?" makes sense.
 *
 * Kept only in this process: never written to disk or logged, gone after a restart.
 * Each conversation is kept apart, under the hash of the caller's identifier; the identifier
 * itself is not kept. The caller can neither send nor read history. A change of `scope`
 * (owner, store, sign-in epoch, areas) forgets every conversation.
 */
import { createHash } from "node:crypto";
import type { LocalToolMessage, ToolUse } from "./server-ai-provider";

export interface Exchange {
  question: string;
  answer: string;
  at: Date;
  toolCalls?: readonly ToolUse[];
}

const MAX_CONVERSATIONS = 20;
const MAX_EXCHANGES = 5;
const MAX_CHARACTERS = 8000;
const IDLE_MS = 60 * 60_000;
const SWEEP_MS = 60_000;

let scope: string | null = null;
let sweeper: ReturnType<typeof setInterval> | undefined;
/** From the least to the most recently used. */
const conversations = new Map<string, Exchange[]>();

const keyOf = (conversation: string) => createHash("sha256").update(conversation).digest("hex");
const size = (items: readonly Exchange[]) => items.reduce((sum, item) => sum + item.question.length + item.answer.length +
  (item.toolCalls ?? []).reduce((length, call) => length + call.name.length + call.arguments.length, 0), 0);

export const remembersAnything = (): boolean => conversations.size > 0;

/** Forgets idle conversations, and all of them when the scope has changed or is not available (null). */
export function forgetStale(currentScope: string | null, now: Date): void {
  if (scope !== currentScope) conversations.clear();
  scope = currentScope;
  for (const [key, exchanges] of conversations) {
    if (now.getTime() - exchanges[exchanges.length - 1].at.getTime() > IDLE_MS) conversations.delete(key);
  }
  if (!conversations.size) {
    clearInterval(sweeper);
    sweeper = undefined;
  }
}

/** Earlier exchanges of one conversation, oldest first. An hour without a message starts a new one. */
export function recallExchanges(currentScope: string, conversation: string, now: Date): readonly Exchange[] {
  forgetStale(currentScope, now);
  const key = keyOf(conversation), exchanges = conversations.get(key);
  if (!exchanges) return [];
  conversations.delete(key);
  conversations.set(key, exchanges);
  return [...exchanges];
}

/** `scopeNow` is asked every minute while anything is remembered, so nothing outlives the owner's access. */
export function rememberExchange(currentScope: string, conversation: string, exchange: Exchange, scopeNow: () => string | null): void {
  if (scope !== currentScope || size([exchange]) > MAX_CHARACTERS) return;
  const key = keyOf(conversation);
  // Two overlapping requests may finish in the other order than they were asked.
  const exchanges = [...(conversations.get(key) ?? []), exchange].sort((a, b) => a.at.getTime() - b.at.getTime());
  while (exchanges.length > MAX_EXCHANGES || size(exchanges) > MAX_CHARACTERS) exchanges.shift();
  conversations.delete(key);
  conversations.set(key, exchanges);
  for (const oldest of conversations.keys()) {
    if (conversations.size <= MAX_CONVERSATIONS) break;
    conversations.delete(oldest);
  }
  if (!sweeper) {
    sweeper = setInterval(() => forgetStale(scopeNow(), new Date()), SWEEP_MS);
    sweeper.unref();
  }
}

/** The conversation for the model. An answer that came from a tool is shown with its call, but without the
 * old result: seeing only the answer, the model imitates it and makes up the next amount. */
export function asMessages(earlier: readonly Exchange[]): LocalToolMessage[] {
  return earlier.flatMap(({ question, answer, toolCalls = [] }, index): LocalToolMessage[] => {
    const calls = toolCalls.map((call, n) => ({ id: `earlier-${index}-${n}`, type: "function" as const, function: { ...call } }));
    return [
      { role: "user", content: question },
      ...(calls.length ? [{ role: "assistant" as const, content: null, tool_calls: calls }] : []),
      ...calls.map(({ id }) => ({ role: "tool" as const, tool_call_id: id, content: "(starší výsledek už není k dispozici, pro další dotaz zavolej nástroj znovu)" })),
      { role: "assistant", content: answer },
    ];
  });
}
