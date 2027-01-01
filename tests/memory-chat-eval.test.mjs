import assert from "node:assert/strict";
import {once} from "node:events";
import {createServer} from "node:http";
import test from "node:test";
import {now, questions, sources, task} from "../scripts/memory-chat-eval/fixtures.mjs";
import {corpora, evaluate, messagesFor, renderedMemoryBytes, screenReply, variants} from "../scripts/memory-chat-eval/run.mjs";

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

test("fake endpoint receives independent requests for every corpus, variant and trial and reports paired issues", async t => {
  const received = [];
  const server = createServer(async (req, res) => {
    const parts = [];
    for await (const chunk of req) parts.push(chunk);
    const body = JSON.parse(Buffer.concat(parts).toString("utf8"));
    received.push({body, url: req.url, headers: req.headers});
    const item = questions.find(entry => entry.question === body.messages.at(-1).content);
    const option = Object.keys(variants).find(key => variants[key] && body.messages[1].content.endsWith(variants[key])) ?? "baseline";
    const near = body.messages[1].content.includes("městské výstavě");
    if (item.id === "Q42" && option === "baseline" && near) {
      res.writeHead(503).end();
      return;
    }
    const content = item.id === "Q08" && option === "baseline" ? "Nevím." :
      item.allowed.length ? item.allowed.map(group => group[0]).join(", ") : "Nevím.";
    res.end(JSON.stringify({model: "fake-synthetic", choices: [{finish_reason: "stop", message: {content}}]}));
  });
  server.listen(0, "127.0.0.1");
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, "listening");

  const report = await evaluate({baseUrl: `http://127.0.0.1:${server.address().port}/v1`, repeats: 2, gateway: true});
  assert.equal(received.length, questions.length * 2 * Object.keys(variants).length * 2);
  assert.deepEqual(report.servedModels, ["fake-synthetic"]);
  assert.equal(report.adjudication, "pending");
  assert.ok(received.every(({body, url, headers}) =>
    url === "/v1/chat/completions" && body.messages.length === 3 && !body.tools && !headers.authorization &&
    body.messages[0].content.includes("nabídnutými nástroji") && body.temperature === 0 && body.max_tokens === 1200));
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
