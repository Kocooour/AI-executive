import { inventsAmount } from "./amount-guard";

export const THINK_BLOCK = /<think>[\s\S]*?<\/think>/g;
export const THINK_TAG = /<\/?think>/;
// "Zkuste použít nástroj pro …", "pomocí nástroje", not a task named "Koupit nástroje".
const WRITES_ABOUT_TOOL = /(?:použ|pomoc|zavol)\p{L}{0,20}\s{1,5}(?:\p{L}{1,30}\s{1,5}){0,2}nástroj(?:e|em|ů)?(?!\p{L})/iu;
// "Seznam účtů není k dispozici v poskytnutých datech.": the data holds only tasks, a tool may have it.
export const CLAIMS_MISSING = /(?<!\p{L})(?:není|nejsou|nemám)\s+(?:\p{L}{1,30}\s+){0,3}(?:k\s+dispozici|dostupn\p{L}{1,2}|v\s+(?:poskytnutých|dostupných)\s+datech)(?!\p{L})/iu;

type Tool = { function: { name: string } };
type Message = { role: string; content: string | null };
type Choice = { finish_reason?: unknown; message: { content?: unknown; tool_calls?: {length?: number} | null } };
type HandoverReason = "tool_call" | "incomplete" | "invalid_text" | "mentions_tool" |
  "claims_missing" | "trailing_colon" | "unsupported_amount";
type MemoryAnswer = { kind: "answer"; message: string; certain: boolean } |
  { kind: "handover"; reason: HandoverReason };

export function spokeOfTool(message: string, tools: readonly Tool[]): boolean {
  return WRITES_ABOUT_TOOL.test(message) || tools.some(tool => message.includes(tool.function.name));
}

/** Decide whether a memory turn can answer or should give way to the conversation without memory. */
export function judgeMemoryAnswer(choice: Choice, messages: readonly Message[], tools: readonly Tool[]): MemoryAnswer {
  if (choice.finish_reason === "tool_calls" || choice.message.tool_calls?.length) {
    return { kind: "handover", reason: "tool_call" };
  }
  if (choice.finish_reason !== "stop") return { kind: "handover", reason: "incomplete" };
  const content = choice.message.content;
  const message = typeof content === "string" ? content.replace(THINK_BLOCK, "").trim() : "";
  if (!message || THINK_TAG.test(message)) return { kind: "handover", reason: "invalid_text" };
  if (spokeOfTool(message, tools)) return { kind: "handover", reason: "mentions_tool" };
  if (tools.length && CLAIMS_MISSING.test(message)) return { kind: "handover", reason: "claims_missing" };
  if (tools.length && message.endsWith(":")) return { kind: "handover", reason: "trailing_colon" };
  const sources = [...messages.filter(({ role }) => role === "system"), ...messages.slice(-1)];
  if (inventsAmount(message, sources)) return { kind: "handover", reason: "unsupported_amount" };
  // A sourced amount may be a budget from memory. Ask the tools first when available.
  return { kind: "answer", message, certain: !tools.length || !inventsAmount(message, []) };
}
