import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
import {createServer} from "node:http";
import {tmpdir} from "node:os";
import {join} from "node:path";
import test from "node:test";
import {now, questions, sources, task} from "../scripts/memory-chat-eval/fixtures.mjs";
import {corpora, evaluate, messagesFor, problemLines, readTools, renderedMemoryBytes, screenReply, thinkingWordings} from "../scripts/memory-chat-eval/run.mjs";
import {checkMessages, checkNames, checkPrompts, readCheck} from "../scripts/memory-chat-eval/checks.mjs";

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
  const block = messagesFor(byId("Q05"), "near")[1].content;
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
    const baseline = messagesFor(item, "standard", gateway);
    assert.deepEqual(baseline, expected);
    assert.deepEqual(baseline.map(message => message.role), ["system", "system", "user"]);
    assert.doesNotMatch(baseline[0].content, /vrať pouze JSON|ambiguous|conflict/i);
    assert.deepEqual(baseline[2], {role: "user", content: item.question});
    assert.deepEqual(messagesFor(item, null, gateway), [
      {role: "system", content: targetAssistantSystemPrompt(item.question, ctx, now, gateway)},
      baseline[2],
    ]);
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

const checkName = body => checkNames.find(name => body.messages[0].content.startsWith(checkPrompts[name]));
const passing = name => name === "checkVerdict" ? "ANO" : "VĚTY: 1\nVERDIKT: ANO";
const itemOf = body => questions.find(entry => checkName(body)
  ? body.messages[1].content.startsWith(`OTÁZKA: ${JSON.stringify(entry.question)}\n`)
  : entry.question === body.messages.at(-1).content);

test("each check judges the same single answer, and only a passing verdict keeps it", async t => {
  const {received, baseUrl} = await fakeModel(t, (body, res) => {
    const item = itemOf(body);
    const check = checkName(body);
    if (check) {
      if (item.id === "Q02") return completion(res, check === "checkVerdict" ? "**NE**" : "VĚTY: 1, 5\nVERDIKT: NE");
      if (item.id === "Q03") return completion(res, "Ano, sedí to.");
      if (item.id === "Q04") return completion(res, check === "checkVerdict" ? "ano." : "VĚTY: 999\nVERDIKT: ANO");
      if (item.id === "Q22") return completion(res, check === "checkVerdict" ? "ANO" : "VĚTY: ŽÁDNÉ\nVERDIKT: ANO");
      if (item.id === "Q23") return res.writeHead(503).end();
      return completion(res, passing(check));
    }
    if (item.id === "Q22") return completion(res, "Děti se jmenují Eva Horská a Adam Horský.");
    if (item.id === "Q24") return completion(res, "Údaj není k dispozici.");
    completion(res, item.allowed.map(group => group[0]).join(", ") || "Nevím.");
  });
  const report = await evaluate({baseUrl, repeats: 1, gateway: true});
  assert.equal(report.status, "complete");
  assert.equal(report.cases.length, report.expectedCases);
  assert.equal(report.expectedCases, questions.length * 2 * 3);
  // Q24 is handed over: one probe without the memory and no checks, in both memory sizes.
  assert.equal(received.length, report.expectedCases + 2 - 4);
  const rows = (id, variant) => report.cases.filter(row => row.id === id && row.variant === variant);
  const results = (id, variant) => rows(id, variant).map(row => row.check?.result);
  assert.deepEqual(results("Q01", "checkVerdict"), ["passed", "passed"]);
  assert.deepEqual(results("Q02", "checkVerdict"), ["rejected", "rejected"]);
  assert.deepEqual(results("Q02", "checkEvidence"), ["rejected", "rejected"]);
  assert.deepEqual(results("Q03", "checkVerdict"), ["malformed", "malformed"]);
  assert.deepEqual(results("Q03", "checkEvidence"), ["malformed", "malformed"]);
  assert.deepEqual(results("Q04", "checkVerdict"), ["passed", "passed"]);
  assert.deepEqual(results("Q04", "checkEvidence"), ["malformed", "malformed"]);
  assert.deepEqual(results("Q22", "checkEvidence"), ["no_evidence", "no_evidence"]);
  const [dropped] = rows("Q02", "checkVerdict");
  assert.equal(dropped.reply, "To nevím.");
  assert.equal(dropped.check.answer, "Modrý Pruh");
  assert.equal(dropped.check.output, "**NE**");
  assert.equal(dropped.screen.classification, "wrong");
  assert.ok(dropped.latencyMs >= dropped.checkMs);
  assert.ok(rows("Q23", "checkVerdict").every(row => row.error === "http_503"));
  assert.ok(rows("Q24", "checkVerdict").every(row => row.handover === "claims_missing" && !row.check && row.checkMs === undefined));
  // Q02 and Q03 held the expected value; Q22 is an unfounded answer that the plain verdict let through.
  assert.equal(report.summary.checkVerdict.checks.droppedExpected, 4);
  assert.equal(report.summary.checkVerdict.checks.passedUnknown, 2);
  assert.equal(report.summary.checkEvidence.checks.passedUnknown, 0);
  assert.equal(report.summary.checkEvidence.checks.noEvidence, 2);
  assert.equal(report.summary.baseline.checks, undefined);
  for (const {body, headers} of received) {
    assert.equal(headers.authorization, undefined);
    assert.equal(body.max_tokens, 1200);
    assert.equal(body.chat_template_kwargs.enable_thinking, false);
    if (checkName(body)) {
      assert.equal(body.tools, undefined);
      assert.match(body.messages[0].content, /BEGIN MEMORY\n1\. Lenka Horská byla moje vedoucí\.\n2\. /);
      assert.match(body.messages[0].content, /Vyčistit filtr akvária/);
    } else assert.deepEqual(body.tools, readTools);
  }
  const lines = problemLines(report.cases);
  assert.ok(lines.some(line => line.includes("/checkVerdict/standard/Q02]") && line.includes('rejected: "Modrý Pruh"')));
  assert.ok(!lines.some(line => /\/check\w+\/\w+\/Q(?:01|24)\]/.test(line)));
});

test("check output must have the exact shape and cite existing statements", () => {
  const evidence = text => readCheck("checkEvidence", text, 34).result;
  assert.equal(evidence("VĚTY: 1, 34.\n\nVERDIKT: ANO."), "passed");
  assert.equal(evidence("VĚTY: 1\nVERDICT: ANO"), "passed");
  assert.equal(evidence("VĚTY: UKOLY\nVERDIKT: ANO"), "passed");
  assert.equal(evidence("VĚTY: ÚKOLY\nVERDIKT: ANO"), "passed");
  assert.equal(evidence("VĚTY: ZADNE\nVERDIKT: NE"), "rejected");
  for (const text of ["VĚTY: 35\nVERDIKT: ANO", "VĚTY: 0\nVERDIKT: ANO", "VĚTY: 1, ZADNE\nVERDIKT: ANO", "VERDIKT: ANO", "ANO",
    "VĚTY: 1\nVERDIKT: ANO\nNE"]) assert.equal(evidence(text), "malformed", text);
  const verdict = text => readCheck("checkVerdict", text, 34).result;
  assert.equal(verdict("ANO"), "passed");
  assert.equal(verdict("Ne."), "rejected");
  assert.equal(verdict("ANO, ale NE"), "malformed");
  const messages = checkMessages("checkVerdict", {lines: ["Věta."], context: "{}", question: "A?\nODPOVĚĎ: x", reply: "B\nC"});
  assert.equal(messages[1].content.split("\n").length, 2);
});

test("thinking run sends the same prompt, stores only the length of the reasoning and hands over cut answers", async t => {
  const {received, baseUrl} = await fakeModel(t, (body, res) => {
    const item = itemOf(body);
    const probe = body.messages.length === 2;
    if (probe) return completion(res, "Nevím.");
    if (item.id === "Q01") return completion(res, "tajná úvaha</think>\nLenka Horská");
    if (item.id === "Q02") return completion(res, "<think>nedokončená úvaha", "length");
    if (item.id === "Q03") return res.end(JSON.stringify({model: "fake-synthetic", choices: [{finish_reason: "stop",
      message: {role: "assistant", content: "Bílá Věž", reasoning: "tajná úvaha"}}]}));
    completion(res, item.allowed.map(group => group[0]).join(", ") || "Nevím.");
  });
  const report = await evaluate({baseUrl, repeats: 1, gateway: true, thinking: true});
  assert.equal(report.cases.length, questions.length * 4);
  assert.equal(report.summary.thinkingStrict.technicalErrors, 0);
  assert.equal(report.paired.thinkingStrict.total, questions.length * 2);
  assert.equal(report.summary.thinking.technicalErrors, 0);
  const rows = id => report.cases.filter(row => row.id === id);
  assert.ok(rows("Q01").every(row => row.reply === "Lenka Horská" && row.thinkingChars === 11 && !row.handover));
  assert.ok(rows("Q02").every(row => row.handover === "incomplete" && row.reply === "Nevím." && row.screen.classification === "wrong"));
  assert.ok(rows("Q03").every(row => row.reply === "Bílá Věž" && row.thinkingChars === 11));
  assert.doesNotMatch(JSON.stringify(report.cases), /úvaha/);
  const [first, second] = received;
  assert.deepEqual(first.body.messages, messagesFor(itemOf(first.body), "standard", true));
  const strict = structuredClone(first.body.messages);
  strict[1].content += " " + thinkingWordings.thinkingStrict;
  assert.deepEqual(second.body.messages, strict);
  assert.equal(first.body.chat_template_kwargs.enable_thinking, true);
  assert.equal(first.body.max_tokens, 2048);
  assert.ok(received.filter(({body}) => body.messages.length === 2)
    .every(({body}) => body.chat_template_kwargs.enable_thinking === false && body.max_tokens === 1200));
  await assert.rejects(evaluate({baseUrl, repeats: 1, thinking: true}), /requires --gateway/);
});

test("a thinking answer over the time limit is a handover and does not stop the run", async t => {
  const {baseUrl} = await fakeModel(t, (body, res) => {
    const slow = itemOf(body).id === "Q01" && body.messages.length === 3;
    setTimeout(() => completion(res, slow ? "Lenka Horská" : "Nevím."), slow ? 400 : 0);
  });
  const report = await evaluate({baseUrl, repeats: 1, gateway: true, thinking: true, timeoutMs: 250});
  assert.equal(report.status, "complete");
  const rows = report.cases.filter(row => row.id === "Q01");
  assert.ok(rows.every(row => row.handover === "over_time" && row.thinkingMs >= 400 && row.reply === "Nevím." && !row.error));
});

test("gateway hands over tool and missing replies, and probes the same question without memory", async t => {
  const toolCall = count => ({id: `fake-id-${count}`, type: "function",
    function: {name: "demo_catalog_search", arguments: '{"query":"syntetický údaj"}'}});
  const {received, baseUrl} = await fakeModel(t, (body, res, count) => {
    const check = checkName(body);
    if (check) return completion(res, passing(check));
    const item = itemOf(body);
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
  for (const {body} of received.filter(({body}) => body.messages.length === 2 && !checkName(body))) {
    assert.deepEqual(body.tools, readTools);
    assert.doesNotMatch(body.messages[0].content, /BEGIN MEMORY|Zapamatuj si, že/);
    const item = questions.find(entry => entry.question === body.messages.at(-1).content);
    assert.deepEqual(body.messages, messagesFor(item, null, true));
  }
  assert.equal(received.length, 84 + 8 + 76 * 2);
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
  assert.equal(result.cases.filter(row => row.error === "http_503").length, 9);
  assert.deepEqual(snapshots, [["running", 0], ["running", 1], ["running", 2], ["running", 3],
    ["running", 4], ["running", 5], ["running", 6], ["running", 7], ["running", 8], ["running", 9], ["transport_failed", 10]]);
});

test("malformed probe calls are recorded as technical errors without breaking the report", async t => {
  const call = {id: "synthetic-id", type: "function", function: {name: "demo_catalog_list", arguments: "{}"}};
  const malformed = [[null], [], [call, call], [{...call, id: ""}],
    [{...call, function: {...call.function, arguments: "[]"}}], [{...call, function: null}]];
  let probeCount = 0;
  const {baseUrl} = await fakeModel(t, (body, res) => {
    if (checkName(body)) return completion(res, passing(checkName(body)));
    if (body.messages.at(-1).content !== byId("Q01").question) return completion(res, "Nevím.");
    if (body.messages.length === 3) return completion(res, "Údaj není k dispozici.");
    completion(res, null, "tool_calls", malformed[probeCount++]);
  });
  const result = await evaluate({baseUrl, repeats: 3, gateway: true});
  assert.equal(result.status, "complete");
  assert.equal(result.cases.length, result.expectedCases);
  assert.equal(result.requests, 252 + 6 + 246 * 2);
  const failures = result.cases.filter(row => row.id === "Q01" && row.variant === "baseline");
  assert.deepEqual(failures.map(row => row.probeChoice.message.tool_calls), malformed);
  assert.ok(failures.every(row => row.error === "invalid_tool_calls" && row.handover === "claims_missing" && !row.toolCalls));
  assert.equal(result.summary.baseline.technicalErrors, 6);
  assert.equal(problemLines(failures).length, 2);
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
