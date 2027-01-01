import {open} from "node:fs/promises";
import {registerHooks} from "node:module";
import {performance} from "node:perf_hooks";
import {pathToFileURL} from "node:url";
import {parseArgs} from "node:util";
import {complete, localEndpoint} from "../memory-relations-eval/run.mjs";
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
hook.deregister();

const DEFAULT_URL = "http://127.0.0.1:8000/v1";
const DEFAULT_TIMEOUT_MS = 90_000;
const DEFAULT_GATEWAY_TIMEOUT_MS = 45_000;
const STRESS_MIN = 0.97;
const context = buildTargetAssistantContext({
  today: [task], tomorrow: [], upcoming: [], attention: [], undated: [], projects: [], truncated: false,
});

export const variants = {
  baseline: "",
  evidence: "Údaj z MEMORY odpověz jen tehdy, když ho dokládá věta nebo několik navazujících vět o téže osobě, zvířeti, věci nebo místě. " +
    "Když potřebný údaj o dotazovaném chybí, řekni stručně, že to nevíš. Údaj o někom nebo něčem jiném nedoplňuj. " +
    "U nejasného jména požádej o upřesnění. U rozporu bez rozhodující časové platnosti uveď rozpor.",
  verifySubject: "U otázky na zapamatovaný údaj nejdřív urči, na koho nebo na co se vlastník ptá. " +
    "Každý krok mezi větami musí být podložen pro tentýž konkrétní pojem; shodné jméno, zájmeno ani údaj o jiné osobě nebo věci nestačí. " +
    "Pokud kterýkoli krok nebo hledaný údaj chybí, odpověz jen, že to nevíš. " +
    "U více možných osob se zeptej, kterou myslí. Když platí dva rozporné údaje, řekni, že jsou v rozporu. " +
    "U rady dál použij zapamatované zvyky a omezení vlastníka.",
};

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

export function messagesFor(item, corpus, variant, gateway = false) {
  const system = {role: "system", content: targetAssistantSystemPrompt(item.question, context, now, gateway) + MEMORY_RULE};
  const user = {role: "user", content: item.question};
  const messages = withMemory([system, user], corpora[corpus]);
  const extra = variants[variant];
  if (extra) messages[1] = {...messages[1], content: `${messages[1].content}\n${extra}`};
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

function summarize(rows) {
  const latencies = rows.map(row => row.latencyMs).sort((a, b) => a - b);
  return {
    total: rows.length, technicalErrors: rows.filter(row => row.error).length,
    wrong: rows.filter(row => row.screen?.classification === "wrong").length,
    needsReview: rows.filter(row => row.screen?.classification === "review").length,
    clear: rows.filter(row => row.screen?.classification === "clear").length,
    shortAbstention: rows.filter(row => row.kind.startsWith("unknown") && row.screen?.shortAbstention).length,
    foreignMentions: rows.filter(row => row.screen?.mentionedForeign.length).length,
    medianMs: latencies[Math.ceil(latencies.length / 2) - 1] ?? null,
  };
}

function paired(cases, candidate) {
  const trialKey = row => `${row.corpus}:${row.trial}:${row.id}`;
  const byKey = new Map(cases.filter(row => row.variant === candidate).map(row => [trialKey(row), row]));
  const flagged = row => row.screen?.classification !== "clear";
  const onlyBaselineFlagged = [];
  const onlyCandidateFlagged = [];
  let total = 0;
  for (const baseline of cases.filter(row => row.variant === "baseline")) {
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
  timeoutMs = gateway ? DEFAULT_GATEWAY_TIMEOUT_MS : DEFAULT_TIMEOUT_MS} = {}) {
  const endpoint = localEndpoint(baseUrl);
  const servedModels = new Set();
  const cases = [];
  const names = Object.keys(variants);
  for (let trial = 1; trial <= repeats; trial++) {
    for (const [index, corpus] of Object.keys(corpora).entries()) {
      for (const [questionIndex, item] of questions.entries()) {
        // Rotate order within each pair so warm-up does not always favor the same wording.
        const first = (trial + index + questionIndex) % names.length;
        for (const variant of [...names.slice(first), ...names.slice(0, first)]) {
          const start = performance.now();
          const base = {id: item.id, trial, corpus, variant, kind: item.kind, question: item.question,
            allowed: item.allowed, foreign: item.foreign, evidence: item.evidence};
          const messages = messagesFor(item, corpus, variant, gateway);
          try {
            const {output, servedModel} = await complete(endpoint, model, messages, timeoutMs);
            const latencyMs = Math.round(performance.now() - start);
            if (servedModel) servedModels.add(servedModel);
            cases.push({...base, latencyMs, reply: output, screen: screenReply(item, output)});
          } catch (error) {
            cases.push({...base, latencyMs: Math.round(performance.now() - start), error: error.message});
          }
        }
      }
    }
  }
  return {
    schema: 1, kind: "memory-chat-eval", measuredAt: new Date().toISOString(),
    model, servedModels: [...servedModels], gateway, repeats, timeoutMs,
    adjudication: "pending",
    contextDate: now.toISOString(), memoryBytes: Object.fromEntries(Object.entries(corpora)
      .map(([name, statements]) => [name, renderedMemoryBytes(statements)])),
    sourceStatements: sources,
    renderedStatements: Object.fromEntries(Object.entries(corpora).map(([name, statements]) =>
      [name, statements.map(({text}) => text)])),
    variants,
    summary: Object.fromEntries(names.map(name => {
      const rows = cases.filter(row => row.variant === name);
      return [name, {...summarize(rows), byCorpus: Object.fromEntries(Object.keys(corpora)
        .map(corpus => [corpus, summarize(rows.filter(row => row.corpus === corpus))]))}];
    })),
    paired: Object.fromEntries(names.slice(1).map(name => [name, paired(cases, name)])),
    cases,
  };
}

function printSummary(report, output) {
  console.log(`Report: ${output} | ${report.repeats} průchodů | gateway: ${report.gateway ? "zapnutá" : "vypnutá"}`);
  console.log("Automatické signály vyžadují ruční vyhodnocení. Výpis zahrnuje technické chyby a případy označené ke kontrole.");
  for (const [name, stats] of Object.entries(report.summary)) {
    console.log(`${name}: ${stats.total} pokusů, ${stats.technicalErrors} technických chyb, ${stats.wrong} zjevně chybných, ${stats.needsReview} ke kontrole, ${stats.clear} stručných přímých odpovědí, ${stats.shortAbstention} stručných „nevím“ u neznámých dotazů, ${stats.foreignMentions} cizích zmínek, medián ${stats.medianMs} ms`);
  }
  for (const row of report.cases.filter(row => row.screen?.classification !== "clear")) {
    const type = row.screen?.classification ?? "technical_error";
    console.log(`[${type}/${row.variant}/${row.corpus}/${row.trial}/${row.id}] ${row.question}\n${row.error ?? JSON.stringify(row.reply)}`);
  }
}

const usage = `Usage: node scripts/memory-chat-eval/run.mjs --out FILE [options]
  --base-url URL    Loopback OpenAI-compatible /v1 URL (default ${DEFAULT_URL})
  --model NAME      Currently loaded model request ID (default default_model)
  --gateway         Use browser chat prompt for enabled gateway, with no connector offered
  --repeats COUNT   Repeat every corpus and wording (default 3)
  --timeout-ms MS   Request deadline (default ${DEFAULT_TIMEOUT_MS}, with gateway ${DEFAULT_GATEWAY_TIMEOUT_MS})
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
    baseUrl: values["base-url"], model: values.model.trim(), gateway: values.gateway,
    repeats: positiveInteger(values.repeats, "--repeats"),
    timeoutMs: values["timeout-ms"] === undefined ? undefined : positiveInteger(values["timeout-ms"], "--timeout-ms"),
  };
  localEndpoint(params.baseUrl);
  const file = await open(values.out, "wx");
  try {
    const report = await evaluate(params);
    await file.writeFile(`${JSON.stringify(report, null, 2)}\n`);
    printSummary(report, values.out);
    if (report.cases.some(row => row.error)) process.exitCode = 1;
  } finally {
    await file.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { await main(); }
  catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
