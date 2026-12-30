import {parseInboxAIChoice,validInboxAIAllowedInput} from "./target-inbox-suggestions";
import type {InboxAIAllowedInput,InboxAIChoice} from "./target-inbox-suggestions";
import { CZ_WEEKDAYS, czechDates, relativeDatesHint } from "./relative-dates";
import { boundToolResponse } from "./bounded-response";
import type { ProposalTool, ToolGatewayRequest, ToolProposal } from "./tool-gateway";
import { asksNewAmount, derivedAmounts, inventsAmount, REFUSAL, spendingWithoutMinus, statesAmount } from "./amount-guard";

export interface ServerAIResult {
  message: string;
  provider: "hermes" | "openai" | "local";
}

async function askHermes(prompt: string): Promise<ServerAIResult | null> {
  const token = process.env.HERMES_BRIDGE_TOKEN?.trim();
  if (!token || process.env.HERMES_AI_ENABLED !== "true") return null;
  const baseUrl = (process.env.HERMES_BRIDGE_URL || "http://127.0.0.1:8787")
    .replace(/\/$/, "");
  const response = await fetch(`${baseUrl}/v1/query`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ prompt }),
    signal: AbortSignal.timeout(90_000),
  });
  if (!response.ok) throw new Error(`Hermes provider returned ${response.status}`);
  const result = await response.json();
  if (Number(result.exit_code) !== 0) throw new Error("Hermes provider failed");
  const message = String(result.stdout || "").trim();
  if (!message) throw new Error("Hermes provider returned an empty response");
  return { message, provider: "hermes" };
}

async function askOpenAI(prompt: string): Promise<ServerAIResult | null> {
  const key = process.env.OPENAI_API_KEY?.trim();
  if (!key) return null;
  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${key}`,
    },
    body: JSON.stringify({
      model: process.env.OPENAI_MODEL || "gpt-5-mini",
      input: [{ role: "user", content: prompt }],
      max_output_tokens: 1200,
    }),
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) throw new Error(`OpenAI provider returned ${response.status}`);
  const data = await response.json();
  const message = (data.output || [])
    .flatMap((output: any) => output.content || [])
    .filter((content: any) => content.type === "output_text")
    .map((content: any) => content.text)
    .join("\n")
    .trim();
  if (!message) throw new Error("OpenAI provider returned an empty response");
  return { message, provider: "openai" };
}


/** Deterministic 14-day calendar: local models miscount weekdays on their own. */
export function localCalendarHint(now: Date = new Date(), timeZone = "Europe/Prague"): string {
  const parts = (date: Date) => {
    const f = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
    return f.format(date);
  };
  const today = parts(now);
  const [y, m, d] = today.split("-").map(Number);
  const days: string[] = [];
  for (let i = 0; i < 14; i++) {
    const day = new Date(Date.UTC(y, m - 1, d + i));
    days.push(`${CZ_WEEKDAYS[day.getUTCDay()]} ${day.toISOString().slice(0, 10)}`);
  }
  // Explicit day ranges instead of "already passed this year": the model applied that rule to relative dates too.
  // End of the next-year range: the day before today, computed in next year (leap years).
  const prev = new Date(Date.UTC(y + 1, m - 1, d - 1));
  const yearRule = m === 1 && d === 1
    ? `je v roce ${y}`
    : `od ${d}. ${m}. do 31. 12. je v roce ${y}, od 1. 1. do ${prev.getUTCDate()}. ${prev.getUTCMonth() + 1}. v roce ${y + 1}`;
  return `Dnes je ${days[0]}. Kalendář dalších dnů: ${days.join("; ")}. Dny v týdnu a relativní data (dnes, zítra, příští úterý) najdi v tomto kalendáři a datum z něj zkopíruj i s rokem. Termín budoucí události nebo úkolu zadaný jen dnem a měsícem: ${yearRule}. Datum s uvedeným rokem ponech.`;
}

/**
 * System prompt for the local model. Relative dates in the user's request are resolved here,
 * deterministically, because the model miscounts days in the calendar list (issue #553).
 * Only the user's request is scanned, not task titles in the context.
 */
export function localSystemPrompt(prompt: string, now: Date = new Date()): string {
  const marker = "User request:";
  const at = prompt.lastIndexOf(marker);
  const request = at >= 0 ? prompt.slice(at + marker.length) : prompt;
  const resolved = relativeDatesHint(request, now);
  return `Jsi Lumi, osobní asistent. Odpovídej česky. ${localCalendarHint(now)}${resolved ? ` ${resolved}` : ""}`;
}

const THINK_BLOCK = /<think>[\s\S]*?<\/think>/g;
const THINK_TAG = /<\/?think>/;

export const LOCAL_AI_UNAVAILABLE =
  "Lokální model je teď nedostupný. Umím dál bezpečně připravit úkol, přesunout ho, dokončit ho nebo vytvořit dnešní přehled.";

/**
 * Local OpenAI-compatible chat completions endpoint (mlx_lm.server on the
 * home server). Configured only by env; no addresses live in this repo.
 */
export type LocalAIMessage = {role: "system" | "user" | "assistant"; content: string};

async function askLocalModel(prompt: string): Promise<ServerAIResult | null> {
  const baseUrl = process.env.LOCAL_AI_BASE_URL?.trim().replace(/\/$/, "");
  if (!baseUrl) return null;
  return requestLocalModel(baseUrl, [
    {role: "system", content: localSystemPrompt(prompt)},
    {role: "user", content: prompt},
  ]);
}

async function requestLocalModel(
  baseUrl: string, messages: readonly LocalAIMessage[], callerSignal?: AbortSignal,
): Promise<ServerAIResult> {
  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      // "default_model" = the model the server was started with; never ask it to load another.
      model: process.env.LOCAL_AI_MODEL?.trim() || "default_model",
      messages,
      // Same generation profile as the accepted eval (ha-automation docs/79): greedy decoding.
      temperature: 0,
      max_tokens: 1200,
      chat_template_kwargs: { enable_thinking: false },
    }),
    signal: callerSignal
      ? AbortSignal.any([callerSignal, AbortSignal.timeout(90_000)])
      : AbortSignal.timeout(90_000),
    // A redirect could carry the private prompt to another origin: never follow it.
    redirect: "error",
  });
  if (!response.ok) throw new Error(`Local model returned ${response.status}`);
  const data = await response.json();
  const choice = data?.choices?.[0];
  // "length" = cut off by max_tokens; the text may be an unfinished thought.
  if (choice?.finish_reason !== "stop") throw new Error("Local model returned an incomplete response");
  const content = choice?.message?.content;
  const message = typeof content === "string" ? content.replace(THINK_BLOCK, "").trim() : "";
  if (THINK_TAG.test(message)) throw new Error("Local model returned an incomplete response");
  if (!message) throw new Error("Local model returned an empty response");
  return { message, provider: "local" };
}

/** Maps a local-model failure to a fixed diagnostic code; never returns error text. */
function localFailureCode(error: unknown): string {
  if (!(error instanceof Error)) return "unknown";
  if (error.message === "Local model returned an empty response") return "empty";
  if (error.message === "Local model returned an incomplete response") return "incomplete";
  const status = /^Local model returned (\d{3})$/.exec(error.message);
  if (status) return `http_${status[1]}`;
  if (error.name === "TimeoutError" || error.name === "AbortError") return "timeout";
  if (error.name === "SyntaxError") return "invalid_json";
  return "request_failed";
}

export type LocalOnlyResult =
  /** `acted`: a write tool was called and the message is only its receipt, with nothing from the context.
   * `pending`: writes that wait for the user's yes, none of them made; the message asks for it,
   * `pendingText` only says what they are. `incomplete`: something else was asked for and is not among them. */
  | {ok: true; message: string; toolCalls?: readonly ToolUse[]; acted?: boolean; pending?: readonly ToolUse[]; pendingText?: string; incomplete?: boolean}
  | {ok: false; code: "private_model_unavailable" | "model_unavailable"};

/** Explicit opt-in; unlike legacy completeServerAI there is no default provider. */
export function privateLocalModelConfigured(): boolean {
  return process.env.AI_PROVIDER?.trim().toLowerCase() === "local" &&
    Boolean(process.env.LOCAL_AI_BASE_URL?.trim().replace(/\/$/, ""));
}

function targetReply(raw: string): string {
  // The prompt hands the model ISO dates; the owner reads them in the Czech form.
  const message = spendingWithoutMinus(czechDates(raw));
  if (Buffer.byteLength(message, "utf8") <= 8192) return message;
  const marker = "\n[…]";
  // Preserve Unicode code points and keep the marker within the byte cap.
  const max = 8192 - Buffer.byteLength(marker, "utf8");
  let end = 0, bytes = 0;
  for (const point of message) {
    bytes += Buffer.byteLength(point, "utf8");
    if (bytes > max) break;
    end += point.length;
  }
  return message.slice(0, end) + marker;
}

/** Target chat never dispatches to Hermes/OpenAI, including on failure. */
export async function completeLocalOnly(
  messages: readonly LocalAIMessage[], callerSignal?: AbortSignal,
): Promise<LocalOnlyResult> {
  if (!privateLocalModelConfigured()) return {ok: false, code: "private_model_unavailable"};
  const baseUrl = process.env.LOCAL_AI_BASE_URL!.trim().replace(/\/$/, "");
  if (callerSignal?.aborted) return {ok: false, code: "model_unavailable"};
  try {
    const {message: raw} = await requestLocalModel(baseUrl, messages, callerSignal);
    if (callerSignal?.aborted) return {ok: false, code: "model_unavailable"};
    return {ok: true, message: targetReply(raw)};
  } catch (error) {
    console.error("Target local AI request failed", localFailureCode(error));
    return {ok: false, code: "model_unavailable"};
  }
}

export async function completeServerAI(prompt: string): Promise<ServerAIResult | null> {
  const preferred = (process.env.AI_PROVIDER?.trim() || "hermes").toLowerCase();
  // Fail closed: a typo must not silently route private context to a cloud provider.
  if (!["hermes", "openai", "local"].includes(preferred)) {
    throw new Error("AI provider configuration is invalid");
  }
  // Local mode keeps private context on the home server: no cloud fallback.
  if (preferred === "local") {
    try {
      return await askLocalModel(prompt);
    } catch (error) {
      // Closed set of codes only: fetch/JSON errors can echo the URL or the response body.
      console.error("Local AI request failed", localFailureCode(error));
      return { message: LOCAL_AI_UNAVAILABLE, provider: "local" };
    }
  }
  const providers = preferred === "openai"
    ? [askOpenAI, askHermes]
    : [askHermes, askOpenAI];
  let lastError: unknown;
  for (const provider of providers) {
    try {
      const result = await provider(prompt);
      if (result) return result;
    } catch (error) {
      lastError = error;
      console.error("AI provider request failed", error instanceof Error ? error.message : error);
    }
  }
  if (lastError) throw lastError;
  return null;
}


/**
 * C-3b OPENAI-ONLY primitive, deliberately NOT wired to any route or UI.
 *
 * SECURITY: the future caller MUST hold the shared consent/dispatch fence
 * before invoking this function, then revalidate ACL, consent epoch and restore
 * generation before using its result. This low-level function is not consent
 * management, an authorization mechanism, a cache, or a suggestion token.
 *
 * Unlike completeServerAI(), this can NEVER dispatch to Hermes/local. It does
 * not log private content or keep the AI response after returning. Explicit store:false disables response-object storage; it does not guarantee
 * zero provider-side safety/abuse retention. Disclose provider policy in docs.
 */
/** Alias to the shared, privacy-limited Inbox suggestion contract. */
export type InboxOpenAIOnlyInput = InboxAIAllowedInput;
export type InboxOpenAIOnlyChoice = InboxAIChoice;

const INBOX_AI_TIMEOUT_MS = 8_000;

const INBOX_AI_RESPONSE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["action","targetName","reason"],
  properties: {
    action: {type: "string",enum:["keep","area","project"]},
    targetName: {type:["string","null"]},
    reason: {type:"string"},
  },
} as const;

/**
 * Caller-owned AbortSignal + independent ~8s cap. A failed OpenAI call returns
 * null; the caller's ONLY fallback is its local deterministic rule engine.
 * This function intentionally never calls completeServerAI().
 */
export async function completeInboxOpenAIOnly(
  input: InboxOpenAIOnlyInput,
  callerSignal: AbortSignal,
): Promise<InboxOpenAIOnlyChoice | null> {
  if (!validInboxAIAllowedInput(input) || !(callerSignal instanceof AbortSignal) ||
      callerSignal.aborted) return null;
  const key = process.env.OPENAI_API_KEY?.trim();
  if (!key) return null;
  const signal = AbortSignal.any([callerSignal,AbortSignal.timeout(INBOX_AI_TIMEOUT_MS)]);
  if (signal.aborted) return null;
  try {
    const response = await fetch("https://api.openai.com/v1/responses", {
      method:"POST",
      headers: {
        "content-type":"application/json",
        authorization:"Bearer " + key,
      },
      body:JSON.stringify({
        model:process.env.OPENAI_MODEL || "gpt-5-mini",
        // One-shot classification: do not persist response objects at OpenAI.
        // This does NOT guarantee zero provider-side abuse/safety logs.
        store:false,
        input:[
          {role:"system",content:"Classify the task against the listed private Area or open private project NAMES only. Return keep/area/project and an exact supplied targetName, or null for keep. Never invent names. Return only the prescribed JSON."},
          {role:"user",content:JSON.stringify({
            taskTitle:input.taskTitle,
            privateAreaNames:input.privateAreaNames,
            privateOpenProjectNames:input.privateOpenProjectNames,
          })},
        ],
        text:{format:{type:"json_schema",name:"lumi_inbox_choice",strict:true,
          schema:INBOX_AI_RESPONSE_SCHEMA}},
        max_output_tokens:2000,
      }),
      signal,
    });
    if (!response.ok || signal.aborted) return null;
    const data = await response.json();
    // HTTP 200 is not completion: an incomplete/cancelled/failed Responses
    // object may still contain a syntactically valid output_text fragment.
    // Fail closed on missing/unknown state, partial messages and ambiguity.
    if (signal.aborted || !data || data.status !== "completed" ||
        !Array.isArray(data.output)) return null;
    const messages = data.output.filter((item: any) => item?.type === "message");
    if (messages.length !== 1) return null;
    const message = messages[0];
    if (message.status !== "completed" || message.role !== "assistant" ||
        !Array.isArray(message.content) || message.content.length !== 1 ||
        message.content[0]?.type !== "output_text" ||
        typeof message.content[0].text !== "string") return null;
    if (signal.aborted) return null;
    return parseInboxAIChoice(message.content[0].text.trim(),input);
  } catch {
    // Do not log provider error bodies: they can include task/Area/project names.
    return null;
  }
}

/** A read tool the model used for an answer, as it wrote the call. */
export type ToolUse = { name: string; arguments: string };

/** Messages of a tool conversation, including calls made for earlier answers. */
export type LocalToolMessage =
  | LocalAIMessage
  | { role: "assistant"; content: null; tool_calls: ToolChatCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

type ToolChatCall = {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
};

function parseToolCalls(value: unknown, maxCalls: number, seen: Set<string>) {
  if (!Array.isArray(value) || value.length === 0 || value.length > maxCalls) {
    throw new Error("invalid_tool_calls");
  }
  return value.map(call => {
    if (typeof call?.id !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(call.id) ||
        seen.has(call.id) || call.type !== "function" ||
        typeof call.function?.name !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(call.function.name) ||
        typeof call.function.arguments !== "string") {
      throw new Error("invalid_tool_calls");
    }
    const argumentBytes = Buffer.byteLength(call.function.arguments);
    // Parse the entire batch before performing the first call.
    let args: unknown;
    try {
      args = JSON.parse(call.function.arguments);
    } catch {
      throw new Error("invalid_tool_calls");
    }
    if (!args || typeof args !== "object" || Array.isArray(args)) throw new Error("invalid_tool_calls");
    seen.add(call.id);
    const toolCall: ToolChatCall = {
      id: call.id, type: "function",
      function: { name: call.function.name, arguments: call.function.arguments },
    };
    return { toolCall, args: args as Record<string, unknown>, argumentBytes };
  });
}

/** Server-only, deliberately unwired. Future callers must authorize the request before calling. */
export async function completeServerAIWithTools(
  prompt: string,
  request: Request,
  options: {
    proposalTools?: readonly ProposalTool[];
    timeoutMs?: number;
  } = {},
): Promise<(ServerAIResult & { proposals: ToolProposal[] }) | null> {
  if (!privateLocalModelConfigured()) return null;
  const result = await runLocalToolLoop([
    { role: "system", content: localSystemPrompt(prompt) },
    { role: "user", content: prompt },
  ], request, options);
  return {
    message: result?.message ?? LOCAL_AI_UNAVAILABLE, proposals: result?.proposals ?? [], provider: "local",
  };
}

/** completeLocalOnly for the target chat with the tools of an enabled gateway. No proposals.
 * `personal` is the same conversation with the owner's memory. With it the model only answers or shows that it wants
 * a tool; the tools themselves run in the conversation without the memory. On the real model the memory replaced values
 * from tools, and text from a connector next to it could ask for it. */
export async function completeLocalOnlyWithTools(
  messages: readonly LocalToolMessage[], request: Request,
  options: { confirmWrites?: boolean; readOnly?: boolean; personal?: readonly LocalToolMessage[] } = {},
): Promise<LocalOnlyResult> {
  if (!privateLocalModelConfigured()) return {ok: false, code: "private_model_unavailable"};
  const result = await runLocalToolLoop(messages, request, options);
  if (!result || (request.signal.aborted && !result.acted)) return {ok: false, code: "model_unavailable"};
  // What waits for a yes is shown exactly as it would run.
  return {ok: true, message: result.pending ? result.message : targetReply(result.message), toolCalls: result.toolCalls, acted: result.acted,
    ...(result.pending ? {pending: result.pending, pendingText: result.pendingText, incomplete: result.incomplete} : {})};
}

/** Makes the writes the user has confirmed, exactly as they were shown and without the model. Returns the receipts.
 * `mayWrite` is asked before each of them: connecting and the earlier ones take time, and the right to write may end. */
export async function runConfirmedWrites(
  calls: readonly ToolUse[], question: string, request: Request, mayWrite: () => boolean,
): Promise<string> {
  const { getStartupToolGateway, NOT_WRITTEN } = await import("./tool-gateway");
  const signal = AbortSignal.any([AbortSignal.timeout(CONFIRMED_WRITES_TIMEOUT_MS), request.signal]);
  const receipts: string[] = [];
  let gateway: ToolGatewayRequest | null | undefined;
  try {
    gateway = await getStartupToolGateway()?.openRequest(request, { signal, expired: () => signal.aborted }, [], [question]);
    for (const { name, arguments: text } of calls) {
      const result = mayWrite() ? await gateway?.call(name, JSON.parse(text), Buffer.byteLength(text)) : null;
      receipts.push(result?.receipt ?? NOT_WRITTEN);
    }
  } catch {
    console.error("Confirmed writes failed");
    // call() reports its own failures, so nothing was sent for the missing ones.
    while (receipts.length < calls.length) receipts.push(NOT_WRITTEN);
  } finally {
    await gateway?.close().catch(() => undefined);
  }
  return receipts.join("\n");
}

const CONFIRMED_WRITES_TIMEOUT_MS = 40_000;
const USE_TOOL = "Nástroj rovnou použij a pak odpověz na můj dotaz.";
// "Zkuste použít nástroj pro …", "pomocí nástroje", not a task named "Koupit nástroje".
const WRITES_ABOUT_TOOL = /(?:použ|pomoc|zavol)\p{L}{0,20}\s{1,5}(?:\p{L}{1,30}\s{1,5}){0,2}nástroj(?:e|em|ů)?(?!\p{L})/iu;
// "Seznam účtů není k dispozici v poskytnutých datech.": the data hold only tasks, a tool may have it.
const CLAIMS_MISSING = /(?<!\p{L})(?:není|nejsou|nemám)\s+(?:\p{L}{1,30}\s+){0,3}(?:k\s+dispozici|dostupn\p{L}{1,2}|v\s+(?:poskytnutých|dostupných)\s+datech)(?!\p{L})/iu;

const UNVERIFIED = "Tenhle údaj se mi teď nepodařilo ověřit, proto ho neuvádím.";
/** Shown instead of, or before, an answer to a request for an action when no action ran. The model may claim one. */
const NOTHING_DONE = "Nic jsem teď neprovedla ani nezměnila.";
const ASK_SEPARATELY = "Na údaje se mě prosím zeptej zvlášť.";
const WRITE_ALLOWED = "Výjimka ze zákazu změn: když poslední dotaz přímo žádá o akci, kterou umí nabídnutý nástroj, " +
  "rovnou ho zavolej, pro každou žádanou akci jednou. Jiné změny neumíš.";

/** Returns null after any failure; only a fixed diagnostic code is logged. */
async function runLocalToolLoop(
  initialMessages: readonly LocalToolMessage[],
  request: Request,
  options: { proposalTools?: readonly ProposalTool[]; timeoutMs?: number; confirmWrites?: boolean; readOnly?: boolean;
    personal?: readonly LocalToolMessage[] } = {},
): Promise<{ message: string; proposals: ToolProposal[]; toolCalls: ToolUse[]; acted?: boolean; pending?: ToolUse[]; pendingText?: string; incomplete?: boolean } | null> {
  const local = () => process.env.AI_PROVIDER?.trim().toLowerCase() === "local";
  const baseUrl = process.env.LOCAL_AI_BASE_URL!.trim().replace(/\/$/, "");
  let diagnostic = "request_failed";
  let gateway: ToolGatewayRequest | null | undefined;
  let expired = () => false;
  let firstAnswer: string | null = null;
  const toolCalls: ToolUse[] = [];
  // What the write tools did. Once there is one, no failure may hide it from the user.
  const receipts: string[] = [];
  // Writes with wrong arguments. The model may still correct one, see `corrected`.
  let refused: { receipt: string; round: number }[] = [];
  const pending: ToolUse[] = [], asks: string[] = [];
  // For planning every refused write counts, until the same tool is called right in a later round.
  const unresolved: { name: string; round: number }[] = [];
  const done = () => [...receipts, ...new Set(refused.map(({ receipt }) => receipt))];
  try {
    const startedAt = performance.now();
    const maxToolCalls = 4;
    const maxTimeoutMs = 90_000;
    const timeoutMs = options.timeoutMs ?? maxTimeoutMs;
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > maxTimeoutMs) {
      throw new Error("invalid_tool_request_timeout");
    }
    const timeSignal = AbortSignal.timeout(timeoutMs);
    const signal = AbortSignal.any([timeSignal, request.signal]);
    expired = () => signal.aborted || performance.now() - startedAt >= timeoutMs;
    if (process.env.AI_EXECUTIVE_TOOL_GATEWAY === "1") {
      const { getStartupToolGateway } = await import("./tool-gateway");
      // The previous question too, so that "A kdy se to stalo?" keeps the tools of its topic.
      const questions = initialMessages.flatMap(({ role, content }) => role === "user" && content ? [content] : []).slice(-2);
      gateway = (await getStartupToolGateway()?.openRequest(
        request, { signal, expired }, options.proposalTools, questions, options.confirmWrites, options.readOnly)) ?? null;
    }

    const messages: LocalToolMessage[] = [...initialMessages];
    // Earlier answers may be out of date, so only the data and the last question count as a source.
    const question = initialMessages.at(-1)?.content ?? "";
    const current = [...initialMessages.filter(({ role }) => role === "system"), ...initialMessages.slice(-1)];
    const writeTopic = gateway?.writeTopic === true;
    if (writeTopic && !options.readOnly && messages[0]?.role === "system") {
      messages[0] = { role: "system", content: `${messages[0].content}\n${WRITE_ALLOWED}` };
    }
    let reads = 0;
    let unanswered = false;   // a call that was neither a write nor brought any data
    const proposals: ToolProposal[] = [];
    const seen = new Set<string>();
    const ask = async (asked: readonly LocalToolMessage[], tools: ReturnType<ToolGatewayRequest["modelTools"]>, round: number, limit = signal) => {
      if (!local() || expired()) throw new Error("local_tool_request_closed");
      const response = await fetch(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: process.env.LOCAL_AI_MODEL?.trim() || "default_model",
          // Without tools on offer, calls made for earlier answers would only confuse the model.
          messages: tools.length || round ? asked : asked.filter(({ role, content }) => role !== "tool" && content !== null),
          ...(tools.length ? { tools } : {}),
          temperature: 0, max_tokens: 1200, chat_template_kwargs: { enable_thinking: false },
        }),
        signal: limit,
        redirect: "error",
        cache: "no-store",
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error("local_tool_http_failed");
      }
      diagnostic = "invalid_response";
      const data = await boundToolResponse(response, 256 * 1024).json();
      if (!local() || expired()) throw new Error("local_tool_request_closed");
      const choice = Array.isArray(data?.choices) && data.choices.length === 1 ? data.choices[0] : null;
      if (choice?.message?.role !== "assistant") throw new Error("invalid_local_tool_response");
      return choice;
    };
    const spokeOfTool = (message: string, tools: ReturnType<ToolGatewayRequest["modelTools"]>) =>
      WRITES_ABOUT_TOOL.test(message) || tools.some(tool => message.includes(tool.function.name));
    /** An answer given with the memory, null when the model wants a tool, has no data or the amount has no source. */
    const personalAnswer = async (): Promise<{ message: string; certain: boolean } | null> => {
      const personal = options.personal!, tools = gateway?.modelTools() ?? [];
      try {
        // Half of the time stays for the conversation without the memory.
        const choice = await ask(personal, tools, 0, AbortSignal.any([signal, AbortSignal.timeout(Math.ceil(timeoutMs / 2))]));
        const message = choice.finish_reason === "stop" && !choice.message.tool_calls?.length && typeof choice.message.content === "string"
          ? choice.message.content.replace(THINK_BLOCK, "").trim() : "";
        if (!message || THINK_TAG.test(message) || spokeOfTool(message, tools) ||
            (tools.length && (CLAIMS_MISSING.test(message) || message.endsWith(":"))) ||
            inventsAmount(message, [...personal.filter(({ role }) => role === "system"), ...personal.slice(-1)])) return null;
        // "Na jídlo zbývá 5 000 Kč" may be a budget from the memory: with any amount the tools are asked first.
        return { message, certain: !tools.length || !inventsAmount(message, []) };
      } catch {
        if (!local() || expired()) throw new Error("local_tool_request_closed");
        return null; // the conversation without the memory still answers
      }
    };
    // A connector's topic and a follow-up on it or on what a tool returned belong to the tools. The web chat keeps no tool messages.
    const lastTurn = initialMessages.slice(0, -1).map(({ role }) => role).lastIndexOf("user");
    const followsTool = gateway?.followsTopic === true ||
      lastTurn >= 0 && initialMessages.slice(lastTurn).some(({ role }) => role === "tool");
    const general = options.personal !== undefined && !gateway?.topic;
    let withMemory: Awaited<ReturnType<typeof personalAnswer>> | undefined;
    if (general && !followsTool) {
      withMemory = await personalAnswer();
      if (withMemory?.certain) return { message: withMemory.message, proposals, toolCalls };
    }
    for (let round = 0; round <= maxToolCalls; round++) {
      diagnostic = "request_failed";
      const tools = gateway?.modelTools() ?? [];
      const choice = await ask(messages, tools, round);
      if (choice.finish_reason === "stop") {
        const { content, tool_calls } = choice.message;
        if (tool_calls != null && (!Array.isArray(tool_calls) || tool_calls.length > 0)) {
          throw new Error("invalid_local_tool_response");
        }
        const message = typeof content === "string" ? content.replace(THINK_BLOCK, "").trim() : "";
        if (!message || THINK_TAG.test(message)) throw new Error("invalid_local_tool_response");
        // "Kolik je 15 % z 2000 Kč?" may be arithmetic: the model is asked again, but its answer stands.
        const invented = gateway !== undefined && !toolCalls.length && !statesAmount(question) &&
          // "A včera?" asks for a new amount, so one from an earlier answer is no source for it.
          (asksNewAmount(question) ? inventsAmount(message, current) : inventsAmount(message, initialMessages, derivedAmounts(initialMessages)));
        // In a conversation the model imitates its earlier answers: it states a made-up value about the
        // connector's topic, or only announces a list ("Seznam účtů:"). A refused action stays refused.
        const announced = tools.length > 0 && !toolCalls.length && message.endsWith(":");
        const onTopic = !REFUSAL.test(message) && !toolCalls.length ? gateway?.topic : null;
        const unread = announced || onTopic === "available";
        // The connector for this topic did not answer, so whatever the model says about it has no source.
        const unreachable = onTopic === "unavailable";
        // The model sometimes writes about a tool, or makes up an amount, instead of calling one. Ask once
        // more, on top of the usual rounds, and keep this answer in case the second attempt fails.
        if (round === 0 && firstAnswer === null && tools.length && !unreachable &&
            (unread || CLAIMS_MISSING.test(message) || spokeOfTool(message, tools) || inventsAmount(message, current))) {
          firstAnswer = writeTopic ? NOTHING_DONE : invented || unread ? UNVERIFIED : message;
          messages.push({ role: "assistant", content: message }, { role: "user", content: USE_TOOL });
          round--;
          continue;
        }
        // Only the receipts say what was done. The model's own words are dropped even when it read some data:
        // it adds actions that never happened, and those cannot be told from the data.
        const rest = reads ? [ASK_SEPARATELY] : [];
        if (pending.length) {
          return { message: [...done(), `Mám provést tohle? ${asks.join("; ")}. Napiš „ano“, platí to 10 minut.`, ...rest].join("\n"),
            proposals, toolCalls, pending, pendingText: asks.join("; "), incomplete: receipts.length > 0 || unresolved.length > 0 || refused.length > 0 || reads > 0 || unanswered };
        }
        if (receipts.length) return { message: [...done(), ...rest].join("\n"), proposals, toolCalls, acted: true };
        // "Neumím to, ale už jsem …" is not just a refusal.
        if (writeTopic && !(REFUSAL.test(message) && !/(?<!\p{L})jsem(?!\p{L})/iu.test(message))) {
          // A read-only question may just share its topic with an action ("Svítí světla?"), so its answer stays,
          // unless nothing was read and the model talks about what it did.
          const read = options.readOnly && !invented && (reads || !/(?<!\p{L})jsem(?!\p{L})/iu.test(message)) ? [message] : rest;
          return { message: [NOTHING_DONE, ...read].join(" "), proposals, toolCalls };
        }
        const unverified = invented || announced || unreachable;
        // Nothing may cover up a tool that failed or a refused action.
        if (general && !unverified && !seen.size && !REFUSAL.test(message)) {
          if (withMemory === undefined) withMemory = await personalAnswer().catch(() => null);
          if (withMemory) return { message: withMemory.message, proposals, toolCalls };
        }
        return { message: unverified ? UNVERIFIED : message, proposals, toolCalls };
      }
      if (choice.finish_reason !== "tool_calls" || round === maxToolCalls ||
          (choice.message.content != null && typeof choice.message.content !== "string")) {
        throw new Error("incomplete_local_tool_response");
      }

      diagnostic = "invalid_tool_calls";
      const calls = parseToolCalls(choice.message.tool_calls, maxToolCalls, seen);
      messages.push({ role: "assistant", content: null, tool_calls: calls.map(call => call.toolCall) });
      // A later write corrects the refused one only when the message asks for a single thing. Otherwise it may
      // be the next request, and the user has to learn that the refused one was not done.
      const corrected = () => {
        if (gateway?.singleRequest) refused = refused.filter(earlier => earlier.round === round);
      };
      for (const { toolCall, args, argumentBytes } of calls) {
        if (!local() || expired()) throw new Error("local_tool_request_closed");
        const result = await gateway?.call(toolCall.function.name, args, argumentBytes);
        if (result?.proposal) proposals.push(result.proposal);
        // Only calls that brought data: a refused or failed one is no source for an answer.
        const data = result?.content.startsWith("<external_tool_data") === true;
        if (data) reads++;
        if (!data && !result?.pending && !result?.receipt && !result?.proposal && result?.content !== "already_done") unanswered = true;
        const correctable = result?.receipt !== undefined && result.content === "invalid_arguments";
        if (result?.pending || correctable) {
          const corrected = unresolved.findIndex(({ name, round: before }) => name === toolCall.function.name && before < round);
          if (corrected >= 0) unresolved.splice(corrected, 1);
          if (correctable) unresolved.push({ name: toolCall.function.name, round });
        }
        if (result?.pending) {
          pending.push({ ...toolCall.function });
          asks.push(result.pending);
          corrected();
        }
        if (result?.receipt) {
          if (correctable) {
            refused.push({ receipt: result.receipt, round });
          } else {
            corrected();
            receipts.push(result.receipt);
          }
        }
        if (result?.proposal || result?.receipt || data) toolCalls.push({ ...toolCall.function });
        messages.push({ role: "tool", tool_call_id: toolCall.id, content: result?.content ?? "tool_unavailable" });
      }
    }
  } catch {
    console.error("Local AI tool request failed", expired() ? "timeout" : diagnostic);
    if (receipts.length) return { message: done().join("\n"), proposals: [], toolCalls, acted: true };
    return firstAnswer !== null && local() && !expired() ? { message: firstAnswer, proposals: [], toolCalls: [] } : null;
  } finally {
    await gateway?.close();
  }
  return null;
}
