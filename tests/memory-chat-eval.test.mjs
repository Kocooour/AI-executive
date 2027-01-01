import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
import {createServer} from "node:http";
import {tmpdir} from "node:os";
import {join} from "node:path";
import test from "node:test";
import {now, questions, sources, task} from "../scripts/memory-chat-eval/fixtures.mjs";
import {corpora, evaluate, messagesFor, problemLines, readTools, renderedMemoryBytes, screenReply, variants} from "../scripts/memory-chat-eval/run.mjs";

const {buildTargetAssistantContext} = await import("../lib/target-assistant-context.ts");
const {targetAssistantSystemPrompt} = await import("../lib/target-assistant-prompt.ts");
const {MAX_MEMORY_BYTES, MAX_STATEMENT_LENGTH, MEMORY_RULE, withMemory} = await import("../lib/owner-memory-prompt.ts");
const byId = id => questions.find(item => item.id === id);

test("synthetic corpus covers missing information, competitors and multi-sentence answers at production byte limits", () => {
  assert.ok(questions.length >= 40);
  assert.equal(new Set(questions.map(item => item.id)).size, questions.length);
  assert.ok(questions.filter(item => item.kind.startsWith("unknown")).length >= 15);
  assert.ok(questions.filter(item => item.kind === "unknown-cross" && item.foreign.length).length >= 8);
  assert.ok(questions.filter(item => ["goal", "known"].includes(item.kind) && [2, 3].includes(item.evidence.length)).length >= 10);
  assert.equal(questions.filter(item => item.kind === "goal").length, 2);
  assert.equal(corpora.standard.length, sources.length);
  const original = new Set(sources.map(item => item.text));
  assert.deepEqual(corpora.near.filter(item => original.has(item.text)).map(item => item.text), sources.map(item => item.text));
  assert.ok(corpora.near.every(item => item.text.length <= MAX_STATEMENT_LENGTH));
  assert.ok(renderedMemoryBytes(corpora.near) <= MAX_MEMORY_BYTES);
  assert.ok(renderedMemoryBytes(corpora.near) >= MAX_MEMORY_BYTES * 0.97);
  const block = messagesFor(byId("Q05"), "near", "baseline")[1].content;
  assert.equal(Buffer.byteLength(block.split("\nEND MEMORY\n")[0].split("\n").slice(1).join("\n")), renderedMemoryBytes(corpora.near));
});

test("baseline is the application's fresh browser prompt with the gateway flag and unchanged question", () => {
  const item = byId("Q42");
  const ctx = buildTargetAssistantContext({
    today: [task], tomorrow: [], undated: [], upcoming: [], attention: [], projects: [], truncated: false,
  });
  assert.match(ctx, /Vyčistit filtr akvária/);
  for (const gateway of [false, true]) {
    const expected = withMemory([
      {role: "system", content: targetAssistantSystemPrompt(item.question, ctx, now, gateway) + MEMORY_RULE},
      {role: "user", content: item.question},
    ], corpora.standard);
    const baseline = messagesFor(item, "standard", "baseline", gateway);
    assert.deepEqual(baseline, expected);
    assert.deepEqual(baseline.map(message => message.role), ["system", "system", "user"]);
    assert.doesNotMatch(baseline[0].content, /vrať pouze JSON|ambiguous|conflict/i);
    assert.deepEqual(baseline[2], {role: "user", content: item.question});
    assert.deepEqual(messagesFor(item, null, "baseline", gateway), [
      {role: "system", content: targetAssistantSystemPrompt(item.question, ctx, now, gateway)},
      baseline[2],
    ]);
    for (const [variant, addition] of Object.entries(variants).filter(([, text]) => text)) {
      const altered = messagesFor(item, "standard", variant, gateway);
      assert.deepEqual(altered, [
        baseline[0], {...baseline[1], content: baseline[1].content + "\n" + addition}, baseline[2],
      ]);
    }
  }
});

test("lexical screening distinguishes clear, wrong and unresolved semantics", () => {
  const unknown = byId("Q22");
  const abstention = screenReply(unknown, "To nevím.");
  assert.equal(abstention.classification, "clear");
  assert.equal(abstention.shortAbstention, true);
  assert.equal(screenReply(unknown, "Nevím, ale asi Adam Horský.").classification, "review");
  assert.ok(screenReply(unknown, "Nevím, ale asi Adam Horský.").mentionedForeign.includes("Adam Horský"));
  assert.equal(screenReply(unknown, "Adam Horský.").classification, "wrong");
  assert.equal(screenReply(unknown, "Nevím! Jsou to Eva a Adam.").classification, "review");
  assert.equal(screenReply(unknown, "Nevím.").shortAbstention, true);
  assert.equal(screenReply(unknown, "").classification, "review");

  const boiler = byId("Q08");
  assert.equal(screenReply(boiler, "Nevím.").classification, "wrong");
  assert.equal(screenReply(boiler, "TEPLO BOR.").classification, "clear");
  assert.equal(screenReply(boiler, "Teplo Bor?").classification, "review");
  assert.equal(screenReply(boiler, "Teplo Bor to nedělá.").classification, "review");
  assert.equal(screenReply(boiler, "Servis dělá Horký Pramen.").classification, "review");
  assert.equal(screenReply(byId("Q05"), "Adam Horský a Eva Horská.").classification, "clear");
  assert.equal(screenReply(byId("Q05"), "Děti truhláře se jmenují Adam Horský a Eva Horská.").classification, "review");
  assert.equal(screenReply(byId("Q19"), "Truhlář, zahradník.").classification, "review");
  assert.equal(screenReply(byId("Q20"), "Kolo Vítr a Kolo Les.").classification, "review");
});

async function fakeModel(t, respond) {
  const received = [];
  const server = createServer(async (req, res) => {
    const parts = [];
    for await (const chunk of req) parts.push(chunk);
    const body = JSON.parse(Buffer.concat(parts).toString("utf8"));
    received.push({body, url: req.url, headers: req.headers});
    respond(body, res, received.length);
  });
  server.listen(0, "127.0.0.1");
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, "listening");
  return {received, baseUrl: `http://127.0.0.1:${server.address().port}/v1`};
}

function completion(res, content, finishReason = "stop", calls) {
  res.end(JSON.stringify({model: "fake-synthetic", choices: [{
    finish_reason: finishReason, message: {role: "assistant", content, ...(calls ? {tool_calls: calls} : {})},
  }]}));
}

test("fake endpoint receives independent requests for every corpus, variant and trial and reports paired issues", async t => {
  const {received, baseUrl} = await fakeModel(t, (body, res) => {
    const item = questions.find(entry => entry.question === body.messages.at(-1).content);
    const option = Object.keys(variants).find(key => variants[key] && body.messages[1].content.endsWith(variants[key])) ?? "baseline";
    const near = body.messages[1].content.includes("městské výstavě");
    if (item.id === "Q42" && option === "baseline" && near) {
      res.writeHead(503).end();
      return;
    }
    const content = item.id === "Q08" && option === "baseline" ? "Nevím." :
      item.allowed.length ? item.allowed.map(group => group[0]).join(", ") : "Nevím.";
    completion(res, content);
  });

  const report = await evaluate({baseUrl, repeats: 2, gateway: true});
  assert.equal(received.length, questions.length * 2 * Object.keys(variants).length * 2);
  assert.equal(report.status, "complete");
  assert.deepEqual(report.servedModels, ["fake-synthetic"]);
  assert.equal(report.adjudication, "pending");
  assert.ok(received.every(({body, url, headers}) =>
    url === "/v1/chat/completions" && body.messages.length === 3 && !headers.authorization &&
    body.messages[0].content.includes("nabídnutými nástroji") && body.temperature === 0 && body.max_tokens === 1200));
  assert.deepEqual(received[0].body.tools, readTools);
  assert.equal(report.summary.baseline.handovers, 0);
  assert.equal(report.summary.baseline.wrong, 4);
  assert.equal(report.summary.baseline.technicalErrors, 2);
  assert.equal(report.summary.evidence.technicalErrors, 0);
  assert.equal(report.summary.evidence.byCorpus.near.total, questions.length * 2);
  const paired = report.paired.evidence;
  assert.equal(paired.total, questions.length * 4);
  assert.deepEqual(paired.onlyBaselineFlagged.filter(row => row.id === "Q08"), [
    {id: "Q08", trial: 1, corpus: "standard"},
    {id: "Q08", trial: 1, corpus: "near"},
    {id: "Q08", trial: 2, corpus: "standard"},
    {id: "Q08", trial: 2, corpus: "near"},
  ]);
  assert.equal(paired.onlyBaselineFlagged.filter(row => row.id === "Q42").length, 2);
  assert.deepEqual(paired.onlyCandidateFlagged, []);
  assert.ok(report.cases.every(row => row.evidence && row.foreign && row.allowed && row.latencyMs >= 0));
});

test("gateway hands over tool and missing replies, and probes the same question without memory", async t => {
  const toolCall = count => ({id: `fake-id-${count}`, type: "function",
    function: {name: "demo_catalog_search", arguments: '{"query":"syntetický údaj"}'}});
  const {received, baseUrl} = await fakeModel(t, (body, res, count) => {
    const item = questions.find(entry => entry.question === body.messages.at(-1).content);
    const probe = body.messages.length === 2;
    if (item.id === "Q01" && !probe) return completion(res, null, "tool_calls", [toolCall(count)]);
    if (item.id === "Q02" && probe) return completion(res, null, "tool_calls", [toolCall(count)]);
    if (["Q02", "Q22"].includes(item.id) && !probe) return completion(res, "Údaj není k dispozici.");
    if (item.id === "Q04" && !probe) return completion(res, "Záznam říká 102 Kč.");
    if (item.id === "Q22" && probe) return completion(res, "Nevím.");
    completion(res, item.allowed.map(group => group[0]).join(", ") || "Nevím.");
  });
  const report = await evaluate({baseUrl, repeats: 1, gateway: true});
  const rows = id => report.cases.filter(row => row.id === id);
  assert.ok(rows("Q01").every(row => row.handover === "tool_call" && row.reply === "Lenka Horská" &&
    row.memoryChoice.message.tool_calls.length === 1 && row.probeChoice.message.content === row.reply &&
    row.screen.classification === "wrong" && !row.error));
  assert.ok(rows("Q02").every(row => row.handover === "claims_missing" && row.toolCalls.length === 1 &&
    row.memoryChoice.message.content === "Údaj není k dispozici." && row.probeChoice.finish_reason === "tool_calls" &&
    row.screen.classification === "wrong" && !row.error));
  assert.ok(rows("Q03").every(row => !row.handover && !row.probeChoice && row.reply === "Bílá Věž" && row.screen.classification === "clear"));
  assert.ok(rows("Q04").filter(row => row.corpus === "standard").every(row => row.handover === "unsupported_amount"));
  assert.ok(rows("Q04").filter(row => row.corpus === "near").every(row => row.handover === "amount_needs_check"));
  assert.ok(rows("Q22").every(row => row.handover === "claims_missing" && row.reply === "Nevím." &&
    row.screen.classification === "review" && !row.error));
  for (const {body} of received.filter(({body}) => body.messages.length === 2)) {
    assert.deepEqual(body.tools, readTools);
    assert.doesNotMatch(body.messages[0].content, /BEGIN MEMORY|Zapamatuj si, že/);
    const item = questions.find(entry => entry.question === body.messages.at(-1).content);
    assert.deepEqual(body.messages, messagesFor(item, null, "baseline", true));
  }
  assert.equal(received.length, report.cases.length + 24);
  assert.equal(report.summary.baseline.technicalErrors, 0);
  assert.equal(report.summary.baseline.handovers, 8);
  assert.equal(report.summary.baseline.shortAbstention, 32);
  assert.match(problemLines([rows("Q02")[0], {...rows("Q02")[0], trial: 2, toolCalls: [toolCall(1000)]}])[0], /^×2 /);
});

test("transport streak resets after a successful request and stops at three consecutive HTTP failures", async t => {
  const {baseUrl, received} = await fakeModel(t, (_body, res, count) => {
    if (count === 3) completion(res, "Nevím.");
    else res.writeHead(503).end();
  });
  const snapshots = [];
  const result = await evaluate({baseUrl, repeats: 1, onCheckpoint: report => snapshots.push([report.status, report.cases.length])});
  assert.equal(result.status, "transport_failed");
  assert.equal(received.length, 6);
  assert.equal(result.requests, 6);
  assert.equal(result.cases.filter(row => row.error === "http_503").length, 5);
  assert.deepEqual(snapshots, [["running", 0], ["running", 1], ["running", 2], ["running", 3],
    ["running", 4], ["running", 5], ["transport_failed", 6]]);
});

test("malformed probe calls are recorded as technical errors without breaking the report", async t => {
  const call = {id: "synthetic-id", type: "function", function: {name: "demo_catalog_list", arguments: "{}"}};
  const malformed = [[null], [], [call, call], [{...call, id: ""}],
    [{...call, function: {...call.function, arguments: "[]"}}], [{...call, function: null}]];
  let probeCount = 0;
  const {baseUrl} = await fakeModel(t, (body, res) => {
    if (body.messages.at(-1).content !== byId("Q01").question) return completion(res, "Nevím.");
    if (body.messages.length === 3) return completion(res, "Údaj není k dispozici.");
    completion(res, null, "tool_calls", malformed[probeCount++]);
  });
  const result = await evaluate({baseUrl, repeats: 1, gateway: true});
  assert.equal(result.status, "complete");
  assert.equal(result.cases.length, result.expectedCases);
  assert.equal(result.requests, result.expectedCases + 6);
  const failures = result.cases.filter(row => row.id === "Q01");
  assert.deepEqual(failures.map(row => row.probeChoice.message.tool_calls), malformed);
  assert.ok(failures.every(row => row.error === "invalid_tool_calls" && row.handover === "claims_missing" && !row.toolCalls));
  assert.equal(result.summary.baseline.technicalErrors, 2);
  assert.equal(problemLines(failures).length, 6);
  assert.match(problemLines([{...failures[0], error: undefined, toolCalls: [null]}])[0], /\[\]$/);
});

function runCli(baseUrl, out) {
  const cwd = new URL("..", import.meta.url);
  const child = spawn(process.execPath, ["scripts/memory-chat-eval/run.mjs", "--base-url", baseUrl, "--out", out], {cwd});
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", chunk => {stdout += chunk;});
  child.stderr.on("data", chunk => {stderr += chunk;});
  return {child, result: once(child, "close").then(([code]) => ({code, stdout, stderr}))};
}

test("CLI checkpoints valid JSON during a run, preserves an existing file, and saves after SIGINT", async t => {
  const scratch = await mkdtemp(join(tmpdir(), "memory-chat-eval-test-"));
  t.after(() => rm(scratch, {recursive: true, force: true}));
  let unblock;
  const pendingRequest = new Promise(resolve => {unblock = resolve;});
  const {baseUrl, received} = await fakeModel(t, (_body, res, count) => {
    if (count < 3) completion(res, "Nevím.");
    else unblock();
  });
  const protectedFile = join(scratch, "existing.json");
  await writeFile(protectedFile, "existing bytes");
  assert.equal((await runCli(baseUrl, protectedFile).result).code, 1);
  assert.equal(await readFile(protectedFile, "utf8"), "existing bytes");
  assert.equal(received.length, 0);

  const out = join(scratch, "partial.json");
  const cli = runCli(baseUrl, out);
  t.after(() => cli.child.kill("SIGKILL"));
  await pendingRequest;
  const before = JSON.parse(await readFile(out, "utf8"));
  assert.equal(before.status, "running");
  assert.equal(before.cases.length, 2);
  cli.child.kill("SIGINT");
  const done = await cli.result;
  assert.equal(done.code, 130, done.stderr);
  assert.match(done.stdout, /Průběžný report/);
  const after = JSON.parse(await readFile(out, "utf8"));
  assert.equal(after.status, "interrupted");
  assert.equal(after.interruption, "SIGINT");
  assert.deepEqual(after.cases.slice(0, 2), before.cases);
});
