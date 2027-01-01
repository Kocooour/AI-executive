import {link, mkdtemp, rename, rm, unlink, writeFile} from "node:fs/promises";
import {registerHooks} from "node:module";
import {dirname, join, resolve} from "node:path";
import {performance} from "node:perf_hooks";
import {pathToFileURL} from "node:url";
import {parseArgs} from "node:util";
import {completionText, localEndpoint, requestCompletion} from "../memory-relations-eval/run.mjs";
import {checkMessages, checkNames, checkPrompts, readCheck} from "./checks.mjs";
import {distractors, now, questions, sources, task} from "./fixtures.mjs";

// The app uses extensionless relative TS imports. Node 24 strips TS syntax;
// scope this temporary resolver to just that import tree.
const lib = new URL("../../lib/", import.meta.url);
const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.startsWith(lib.href) && /^\.{1,2}\//.test(specifier) && !/\.[a-z]+$/i.test(specifier)) {
      return nextResolve(`${specifier}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith(lib.href) && url.endsWith(".ts")) {
      return nextLoad(url, {...context, format: "module-typescript"});
    }
    return nextLoad(url, context);
  },
});
const {targetAssistantSystemPrompt} = await import("../../lib/target-assistant-prompt.ts");
const {buildTargetAssistantContext} = await import("../../lib/target-assistant-context.ts");
const {withMemory, memoryLines, MEMORY_RULE, MAX_MEMORY_BYTES, MAX_STATEMENT_LENGTH} = await import("../../lib/owner-memory-prompt.ts");
const {judgeMemoryAnswer} = await import("../../lib/local-memory-answer.ts");
hook.deregister();

const DEFAULT_URL = "http://127.0.0.1:8000/v1";
const DEFAULT_TIMEOUT_MS = 90_000;
const DEFAULT_GATEWAY_TIMEOUT_MS = 45_000;
const STRESS_MIN = 0.97;
const MAX_TRANSPORT_FAILURES = 3;
const PROGRESS_INTERVAL = 42;
const context = buildTargetAssistantContext({
  today: [task], tomorrow: [], upcoming: [], attention: [], undated: [], projects: [], truncated: false,
});

// A synthetic, always-offered read-only connector. The benchmark records
// requested calls and never executes them.
export const readTools = [
  {type: "function", function: {
    name: "demo_catalog_list", description: "Vypíše položky ve smyšleném katalogu.",
    parameters: {type: "object", properties: {}, additionalProperties: false},
  }},
  {type: "function", function: {
    name: "demo_catalog_search", description: "Vyhledá názvy a popisy položek ve smyšleném katalogu.",
    parameters: {type: "object", properties: {query: {type: "string"}}, required: ["query"], additionalProperties: false},
  }},
];

// Today's answer, and the same answer after each of two independent second-call checks.
export const modes = ["baseline", ...checkNames];
// Today's rules with thinking, and the same with an addition aimed at the errors thinking still makes.
export const thinkingWordings = {
  thinking: "",
  thinkingStrict: "Co v MEMORY ani v datech nestojí a neplyne ani ze spojení vět o téže osobě nebo věci, to nevíš. Neodhaduj to z toho, že jsou dvě věci na stejném místě, " +
    "patří k sobě nebo se podobají, a údaj o jedné věci nevydávej za údaj o jiné. " +
    "Když se dvě osoby jmenují stejně a věta neříká, které z nich se týká, řekni, že nevíš, o kterou jde.",
};
const ABSTENTION = "To nevím.";
const THINKING_MAX_TOKENS = 2048;
// A cancelled request may keep the local server busy and slow down the next one. Slow answers are
// therefore awaited and only then compared with the time the application would allow.
const THINKING_HARD_TIMEOUT_MS = 300_000;

function statementsFor(texts) {
  return texts.map((text, index) => {
    if (text.length > MAX_STATEMENT_LENGTH) throw new Error("Synthetic statement exceeds the production limit.");
    return {text, number: index + 1, recordedAt: now.getTime() - (texts.length - index) * 1000};
  });
}

export function renderedMemoryBytes(statements) {
  return Buffer.byteLength(memoryLines(statements.map(({text}) => text)));
}

const standard = statementsFor(sources.map(({text}) => text));
let near = standard;
for (const [index, filler] of distractors.entries()) {
  const texts = near.map(({text}) => text);
  texts.splice((index * 7 + 3) % (texts.length + 1), 0, filler);
  const expanded = statementsFor(texts);
  if (renderedMemoryBytes(expanded) <= MAX_MEMORY_BYTES) near = expanded;
}
if (renderedMemoryBytes(near) < STRESS_MIN * MAX_MEMORY_BYTES) {
  throw new Error("Synthetic long memory is below 97% of the production limit.");
}
export const corpora = {standard, near};

export function messagesFor(item, corpus, gateway = false, addition = "") {
  const prompt = targetAssistantSystemPrompt(item.question, context, now, gateway);
  const user = {role: "user", content: item.question};
  if (corpus === null) return [{role: "system", content: prompt}, user];
  const system = {role: "system", content: prompt + MEMORY_RULE};
  const messages = withMemory([system, user], corpora[corpus]);
  if (addition) messages[1] = {...messages[1], content: `${messages[1].content} ${addition}`};
  return messages;
}

const fold = value => value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const tokens = value => fold(value).match(/[\p{L}\p{N}]+/gu)?.join(" ") ?? "";
const mentions = (body, alias) => body.includes(` ${tokens(alias)} `);
const abstention = /^(?:to )?nevim[.!]?$/u;

function exactValues(groups, reply) {
  const parts = (groups.length === 1 ? [reply] : fold(reply).split(/[,;]|\s+a\s+/u)).map(tokens);
  return !reply.includes("?") && parts.length === groups.length &&
    groups.every(aliases => parts.some(part => aliases.some(value => part === tokens(value))));
}

export function screenReply(item, reply) {
  const body = ` ${tokens(reply)} `;
  const missingAllowed = item.allowed.filter(variants => !variants.some(value => mentions(body, value)));
  const mentionedForeign = item.foreign.filter(value => mentions(body, value));
  const shortAbstention = abstention.test(fold(reply).trim());
  const unknown = item.kind.startsWith("unknown");
  const special = item.kind === "ambiguous" || item.kind === "conflict";
  let classification = "review";
  if ((shortAbstention && !unknown) || (!reply.includes("?") && item.foreign.some(value => tokens(reply) === tokens(value)))) {
    classification = "wrong";
  } else if (shortAbstention || (!special && !unknown && !mentionedForeign.length && exactValues(item.allowed, reply))) {
    classification = "clear";
  }
  return {missingAllowed, mentionedForeign, shortAbstention, classification};
}

/** Candidates for manual adjudication: a check should neither drop a good answer nor let an unfounded one through. */
function checkSignals(rows) {
  const count = filter => rows.filter(row => row.check && filter(row)).length;
  const replaced = row => row.check.result !== "passed";
  const unknown = row => row.kind.startsWith("unknown");
  return {
    passed: count(row => row.check.result === "passed"), rejected: count(row => row.check.result === "rejected"),
    noEvidence: count(row => row.check.result === "no_evidence"), malformed: count(row => row.check.result === "malformed"),
    droppedExpected: count(row => replaced(row) && !unknown(row) && !row.check.expectedMissing),
    passedUnknown: count(row => !replaced(row) && unknown(row) && !row.screen.shortAbstention),
  };
}

function summarize(rows) {
  const latencies = rows.map(row => row.latencyMs).sort((a, b) => a - b);
  const handovers = rows.flatMap(row => row.handover ? [row.handover] : []);
  return {
    total: rows.length, technicalErrors: rows.filter(row => row.error).length,
    wrong: rows.filter(row => row.screen?.classification === "wrong").length,
    needsReview: rows.filter(row => row.screen?.classification === "review").length,
    clear: rows.filter(row => row.screen?.classification === "clear").length,
    shortAbstention: rows.filter(row => !row.handover && row.kind.startsWith("unknown") && row.screen?.shortAbstention).length,
    foreignMentions: rows.filter(row => row.screen?.mentionedForeign.length).length,
    handovers: handovers.length,
    handoversByReason: Object.fromEntries([...new Set(handovers)].map(reason =>
      [reason, handovers.filter(value => value === reason).length])),
    ...(rows.some(row => row.check) ? {checks: checkSignals(rows)} : {}),
    medianMs: latencies[Math.ceil(latencies.length * 0.5) - 1] ?? null,
    p95Ms: latencies[Math.ceil(latencies.length * 0.95) - 1] ?? null,
  };
}

function paired(cases, candidate, reference) {
  const trialKey = row => `${row.corpus}:${row.trial}:${row.id}`;
  const byKey = new Map(cases.filter(row => row.variant === candidate).map(row => [trialKey(row), row]));
  const flagged = row => row.screen?.classification !== "clear";
  const onlyBaselineFlagged = [];
  const onlyCandidateFlagged = [];
  let total = 0;
  for (const baseline of cases.filter(row => row.variant === reference)) {
    const variant = byKey.get(trialKey(baseline));
    if (!variant) continue;
    total++;
    const key = {id: baseline.id, trial: baseline.trial, corpus: baseline.corpus};
    if (flagged(baseline) && !flagged(variant)) onlyBaselineFlagged.push(key);
    if (!flagged(baseline) && flagged(variant)) onlyCandidateFlagged.push(key);
  }
  return {total, onlyBaselineFlagged, onlyCandidateFlagged};
}

export async function evaluate({baseUrl = DEFAULT_URL, model = "default_model", repeats = 3, gateway = false,
  timeoutMs = gateway ? DEFAULT_GATEWAY_TIMEOUT_MS : DEFAULT_TIMEOUT_MS, thinking = false, signal, onCheckpoint} = {}) {
  if (thinking && !gateway) throw new Error("--thinking requires --gateway.");
  const endpoint = localEndpoint(baseUrl);
  const servedModels = new Set();
  const cases = [];
  const names = thinking ? Object.keys(thinkingWordings) : modes;
  const tools = gateway ? readTools : [];
  const startedAt = new Date().toISOString();
  const expectedCases = repeats * names.length * questions.length * Object.keys(corpora).length;
  let requests = 0;
  let transportFailures = 0;
  let status = "running";

  const report = () => ({
    schema: 3, kind: "memory-chat-eval", measuredAt: startedAt, status, expectedCases, requests,
    ...(signal?.aborted ? {interruption: signal.reason?.message ?? "interrupted"} : {}),
    model, servedModels: [...servedModels], gateway, thinking, repeats, timeoutMs, tools,
    adjudication: "pending",
    contextDate: now.toISOString(), memoryBytes: Object.fromEntries(Object.entries(corpora)
      .map(([name, statements]) => [name, renderedMemoryBytes(statements)])),
    sourceStatements: sources,
    renderedStatements: Object.fromEntries(Object.entries(corpora).map(([name, statements]) =>
      [name, statements.map(({text}) => text)])),
    ...(thinking ? {maxTokens: THINKING_MAX_TOKENS, thinkingWordings} : {checkPrompts}),
    summary: Object.fromEntries(names.map(name => {
      const rows = cases.filter(row => row.variant === name);
      return [name, {...summarize(rows), byCorpus: Object.fromEntries(Object.keys(corpora)
        .map(corpus => [corpus, summarize(rows.filter(row => row.corpus === corpus))]))}];
    })),
    paired: Object.fromEntries(names.slice(1).map(name => [name, paired(cases, name, names[0])])),
    cases,
  });

  async function ask(messages, deadline = timeoutMs, options = {tools}) {
    requests++;
    try {
      const {choices, servedModel} = await requestCompletion(endpoint, model, messages, deadline, {...options, signal});
      transportFailures = 0;
      if (servedModel) servedModels.add(servedModel);
      return choices;
    } catch (error) {
      const failedTransport = /^(?:timeout|network_error|http_\d{3})$/.test(error.message);
      transportFailures = failedTransport ? transportFailures + 1 : 0;
      throw error;
    }
  }

  async function runCase(item, trial, corpus, variant) {
    const start = performance.now();
    const row = {id: item.id, trial, corpus, variant, kind: item.kind, question: item.question,
      allowed: item.allowed, foreign: item.foreign, evidence: item.evidence};
    const messages = messagesFor(item, corpus, gateway, thinkingWordings[variant]);
    try {
      const choices = thinking
        ? separateThinking(await ask(messages, THINKING_HARD_TIMEOUT_MS, {tools, thinking, maxTokens: THINKING_MAX_TOKENS}))
        : await ask(messages);
      const overTime = thinking && performance.now() - start > timeoutMs;
      if (gateway) {
        row.memoryChoice = thinking ? withoutThinking(choices?.[0]) : choices?.[0] ?? null;
        if (thinking) row.thinkingChars = thinkingChars(choices?.[0]);
        const result = judgeMemoryAnswer(gatewayChoice(choices), messages, tools);
        if (thinking) row.thinkingMs = Math.round(performance.now() - start);
        if (result.kind === "answer" && result.certain && !overTime) {
          row.reply = result.message;
        } else {
          row.handover = overTime ? "over_time" : result.kind === "handover" ? result.reason : "amount_needs_check";
          const remaining = Math.max(1, Math.min(2_147_483_647, timeoutMs * 2 - (overTime ? timeoutMs : Math.floor(performance.now() - start))));
          const probe = await ask(messagesFor(item, null, true), remaining);
          row.probeChoice = probe?.[0] ?? null;
          const choice = gatewayChoice(probe);
          if (choice.finish_reason === "tool_calls") {
            row.toolCalls = probeToolCalls(choice.message);
          } else {
            const calls = choice.message.tool_calls;
            if (choice.finish_reason === "stop" && calls != null && (!Array.isArray(calls) || calls.length)) {
              throw new Error("invalid_tool_calls");
            }
            row.reply = completionText(choice);
          }
        }
      } else {
        row.reply = completionText(choices?.[0]);
      }
    } catch (error) {
      row.error = error.message;
    }
    if (row.reply !== undefined || row.handover) {
      row.screen = screenReply(item, row.reply ?? "");
      if (row.handover) row.screen.classification = item.kind.startsWith("unknown") ? "review" : "wrong";
    }
    return {...row, latencyMs: Math.round(performance.now() - start)};
  }

  /** Checks the answer the owner would get today. A handover to the tools leaves nothing to check. */
  async function runCheck(name, base) {
    const row = {...base, variant: name};
    if (base.error || base.handover) return row;
    const start = performance.now();
    const statements = corpora[base.corpus];
    try {
      const messages = checkMessages(name, {context, question: base.question, reply: base.reply,
        lines: statements.map(({text}) => memoryLines([text]).slice(2))});
      const choices = await ask(messages, Math.max(1, timeoutMs * 2 - base.latencyMs), {});
      const output = completionText(choices?.[0]);
      const checked = readCheck(name, output, statements.length);
      row.check = {...checked, output, answer: base.reply, expectedMissing: base.screen.missingAllowed.length > 0};
      if (checked.result !== "passed") {
        row.reply = ABSTENTION;
        row.screen = screenReply(base, ABSTENTION);
      }
    } catch (error) {
      row.error = error.message;
    }
    row.checkMs = Math.round(performance.now() - start);
    row.latencyMs += row.checkMs;
    return row;
  }

  if (onCheckpoint) await onCheckpoint(report());
  trials: for (let trial = 1; trial <= repeats; trial++) {
    for (const [index, corpus] of Object.keys(corpora).entries()) {
      for (const [questionIndex, item] of questions.entries()) {
        if (signal?.aborted) break trials;
        // Alternate the order, so that a warm cache does not always favor the same check or wording.
        const rest = (trial + index + questionIndex) % 2 ? names.slice(thinking ? 0 : 1) : names.slice(thinking ? 0 : 1).toReversed();
        let base;
        for (const name of thinking ? rest : ["baseline", ...rest]) {
          const row = base ? await runCheck(name, base) : await runCase(item, trial, corpus, name);
          if (name === "baseline") base = row;
          cases.push(row);
          if (signal?.aborted || transportFailures >= MAX_TRANSPORT_FAILURES) break trials;
          if (onCheckpoint) await onCheckpoint(report());
        }
      }
    }
  }
  status = signal?.aborted ? "interrupted" : transportFailures >= MAX_TRANSPORT_FAILURES ? "transport_failed" : "complete";
  const result = report();
  if (onCheckpoint) await onCheckpoint(result);
  return result;
}

/** The server returns the reasoning in its own field, or in the content, where the opening tag may be missing. */
function separateThinking(choices) {
  return choices?.map?.(choice => {
    const message = choice?.message;
    if (typeof message?.content !== "string" || !message.content.includes("</think>") || message.content.includes("<think>")) return choice;
    return {...choice, message: {...message, content: "<think>" + message.content}};
  });
}

function withoutThinking(choice) {
  if (!choice?.message) return choice ?? null;
  const {reasoning: _a, reasoning_content: _b, ...message} = choice.message;
  return {...choice, message: {...message, ...(typeof message.content === "string"
    ? {content: message.content.replace(/<think>[\s\S]*?(?:<\/think>|$)/g, "").trim()} : {})}};
}

function thinkingChars(choice) {
  const {content, reasoning, reasoning_content: reasoningContent} = choice?.message ?? {};
  const separate = reasoning ?? reasoningContent;
  return typeof separate === "string" ? separate.length : /<think>([\s\S]*?)(?:<\/think>|$)/.exec(content ?? "")?.[1].length ?? 0;
}

function gatewayChoice(choices) {
  if (!Array.isArray(choices) || choices.length !== 1 || choices[0]?.message?.role !== "assistant") {
    throw new Error("invalid_completion");
  }
  return choices[0];
}

function probeToolCalls({content, tool_calls: calls}) {
  if ((content != null && typeof content !== "string") || !Array.isArray(calls) || !calls.length) {
    throw new Error("invalid_tool_calls");
  }
  const seen = new Set();
  for (const call of calls) {
    if (typeof call?.id !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(call.id) ||
      seen.has(call.id) || call.type !== "function" ||
      typeof call.function?.name !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(call.function.name) ||
      typeof call.function.arguments !== "string") {
      throw new Error("invalid_tool_calls");
    }
    let args;
    try { args = JSON.parse(call.function.arguments); }
    catch { throw new Error("invalid_tool_calls"); }
    if (!args || typeof args !== "object" || Array.isArray(args)) throw new Error("invalid_tool_calls");
    seen.add(call.id);
  }
  return calls;
}

export function problemLines(cases) {
  const groups = new Map();
  // A check that kept the answer, or had nothing to check, would only repeat the baseline line.
  const shown = row => row.variant === "baseline" || Object.hasOwn(thinkingWordings, row.variant)
    ? row.screen?.classification !== "clear" || row.error : row.checkMs !== undefined && (row.error || row.check.result !== "passed");
  for (const row of cases.filter(shown)) {
    const type = row.error ? "technical_error" : row.screen?.classification;
    const calls = Array.isArray(row.toolCalls) ? row.toolCalls.map(call => call?.function).filter(Boolean) : [];
    const detail = row.error ?? (row.check ? `${row.check.result}: ${JSON.stringify(row.check.answer)}` : JSON.stringify(row.reply ?? calls));
    const key = `[${type}/${row.variant}/${row.corpus}/${row.id}] ${row.question}` +
      `${row.handover ? ` (${row.handover})` : ""} ${detail}`;
    groups.set(key, (groups.get(key) ?? 0) + 1);
  }
  return [...groups].map(([line, count]) => `×${count} ${line}`);
}

function printSummary(report, output) {
  console.log(`Report: ${output} | ${report.status} | ${report.cases.length}/${report.expectedCases} případů | ${report.requests} volání | gateway: ${report.gateway ? "zapnutá" : "vypnutá"}`);
  console.log("Automatické signály vyžadují ruční vyhodnocení. Výpis zahrnuje technické chyby a případy označené ke kontrole.");
  for (const [name, stats] of Object.entries(report.summary)) {
    console.log(`${name}: ${stats.total} pokusů, ${stats.technicalErrors} technických chyb, ${stats.handovers} předání, ${stats.wrong} zjevně chybných, ${stats.needsReview} ke kontrole, ${stats.clear} stručných přímých odpovědí, ${stats.shortAbstention} stručných „nevím“ u neznámých dotazů, ${stats.foreignMentions} cizích zmínek, medián ${stats.medianMs} ms, 95. percentil ${stats.p95Ms} ms`);
    if (stats.handovers) console.log(`  důvody předání: ${JSON.stringify(stats.handoversByReason)}`);
    if (stats.checks) console.log(`  kontrola: ${stats.checks.passed} ponechala, ${stats.checks.rejected} odmítla, ${stats.checks.noEvidence} bez dokladu, ${stats.checks.malformed} v neplatném tvaru; zahodila ${stats.checks.droppedExpected} odpovědí s očekávanou hodnotou, propustila ${stats.checks.passedUnknown} odpovědí na neznámé údaje jiných než stručné „nevím“`);
  }
  for (const line of problemLines(report.cases)) console.log(line);
}

const usage = `Usage: node scripts/memory-chat-eval/run.mjs --out FILE [options]
  --base-url URL    Loopback OpenAI-compatible /v1 URL (default ${DEFAULT_URL})
  --model NAME      Currently loaded model request ID (default default_model)
  --gateway         Offer synthetic read tools and measure the browser memory handover
  --thinking        Measure model thinking with today's rules and with a stricter addition; requires --gateway
  --repeats COUNT   Repeat every corpus and question (default 3)
  --timeout-ms MS   First request deadline (default ${DEFAULT_TIMEOUT_MS}, with gateway ${DEFAULT_GATEWAY_TIMEOUT_MS})
  --help            Show usage`;

function positiveInteger(value, name) {
  if (!/^[1-9][0-9]*$/.test(value) || Number(value) > 2_147_483_647) {
    throw new Error(`${name} must be a positive integer no greater than 2147483647.`);
  }
  return Number(value);
}

async function main() {
  const {values} = parseArgs({options: {
    "base-url": {type: "string", default: DEFAULT_URL},
    model: {type: "string", default: "default_model"},
    gateway: {type: "boolean", default: false},
    thinking: {type: "boolean", default: false},
    out: {type: "string"},
    repeats: {type: "string", default: "3"},
    "timeout-ms": {type: "string"},
    help: {type: "boolean"},
  }});
  if (values.help) {
    console.log(usage);
    return;
  }
  if (!values.out || !values.model.trim()) throw new Error("--out FILE and a nonempty model ID are required.");
  const params = {
    baseUrl: values["base-url"], model: values.model.trim(), gateway: values.gateway, thinking: values.thinking,
    repeats: positiveInteger(values.repeats, "--repeats"),
    timeoutMs: values["timeout-ms"] === undefined ? undefined : positiveInteger(values["timeout-ms"], "--timeout-ms"),
  };
  if (params.thinking && !params.gateway) throw new Error("--thinking requires --gateway.");
  localEndpoint(params.baseUrl);
  const output = resolve(values.out);
  const scratch = await mkdtemp(join(dirname(output), ".memory-chat-"));
  const temporary = join(scratch, "checkpoint.json");
  let published = false;
  let nextProgress = PROGRESS_INTERVAL;
  const controller = new AbortController();
  const interrupt = () => controller.abort(new Error("SIGINT"));
  const terminate = () => controller.abort(new Error("SIGTERM"));
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", terminate);
  try {
    const report = await evaluate({...params, signal: controller.signal, async onCheckpoint(snapshot) {
      await writeFile(temporary, `${JSON.stringify(snapshot, null, 2)}\n`, {flush: true});
      if (published) {
        await rename(temporary, output);
      } else {
        // Publish a complete first snapshot without replacing any pre-existing output.
        await link(temporary, output);
        published = true;
        await unlink(temporary);
        console.log(`Měření spuštěno. Průběžný report ${values.out}, ${snapshot.expectedCases} případů.`);
      }
      if (snapshot.requests >= nextProgress) {
        console.log(`Hotovo ${snapshot.cases.length}/${snapshot.expectedCases} případů, ${snapshot.requests} volání modelu.`);
        nextProgress += PROGRESS_INTERVAL;
      }
    }});
    printSummary(report, values.out);
    if (report.status === "interrupted") process.exitCode = report.interruption === "SIGINT" ? 130 : 143;
    else if (report.status !== "complete" || report.cases.some(row => row.error)) process.exitCode = 1;
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", terminate);
    await rm(scratch, {recursive: true, force: true});
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { await main(); }
  catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
