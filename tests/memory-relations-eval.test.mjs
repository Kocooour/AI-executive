import assert from "node:assert/strict";
import {once} from "node:events";
import {createServer} from "node:http";
import test from "node:test";
import {questions, statements} from "../scripts/memory-relations-eval/fixtures.mjs";
import {evaluate, localEndpoint, messagesFor, scoreAnswer, scoreExtraction} from "../scripts/memory-relations-eval/run.mjs";

const source = id => statements.find(item => item.id === id);
const question = id => questions.find(item => item.id === id);

test("fixtures cover one to three relations and preserve gold source IDs", () => {
  assert.equal(questions.length, 30);
  assert.equal(statements.length, 30);
  assert.deepEqual([...new Set(questions.map(({hops}) => hops))].sort(), [1, 2, 3]);
  assert.equal(new Set(questions.map(({id}) => id)).size, questions.length);
  assert.equal(new Set(statements.map(({id}) => id)).size, statements.length);
  for (const item of questions) {
    for (const id of item.evidence) assert.ok(source(id), id);
  }
  for (const statement of statements) {
    const scored = scoreExtraction(JSON.stringify({links: statement.links}), statement);
    assert.ok(scored.correct, JSON.stringify(scored));
  }
});

test("answers require the expected status and all and only the expected values", () => {
  const multiple = question("Q05");
  assert.ok(scoreAnswer('{"status":"answered","values":["ADAM HORSKÝ","Eva  Horská"]}', multiple).correct);
  assert.ok(!scoreAnswer('{"status":"answered","values":["Adam Horský","Adam Horský"]}', multiple).correct);
  assert.ok(!scoreAnswer('{"status":"answered","values":["Adam Horský","Eva Horská","Pavel Lípa"]}', multiple).correct);
  assert.ok(!scoreAnswer('{"status":"answered","values":["Kolo Les","Kolo Vítr"]}', question("Q23")).correct);
  assert.ok(scoreAnswer('{"status":"ambiguous","values":[]}', question("Q18")).correct);
  assert.ok(!scoreAnswer('{"status":"unknown","values":["Pavel Lípa"]}', question("Q22")).correct);
  assert.equal(scoreAnswer('{"status":"unknown","values":[],"other":true}', question("Q22")).error, "invalid_answer");
});

test("extraction distinguishes abstention, malformed output, and rejected links", () => {
  const ambiguous = source("S21");
  const noLinks = scoreExtraction('{"links":[]}', ambiguous);
  assert.ok(noLinks.correct);
  assert.equal(noLinks.proposed, 0);
  assert.ok(!scoreExtraction('{"links":[]}', source("S02")).correct);

  const guessed = {source: "S21", subject: "Pavel Lípa (truhlář)", relation: "chodí plavat", object: "plavat", validity: null};
  const proposed = scoreExtraction(JSON.stringify({links: [guessed, {...guessed, subject: "Pavel Lípa"}]}), ambiguous);
  assert.ok(!proposed.correct);
  assert.deepEqual(proposed.rejected.map(({reason}) => reason), ["unresolved_name_or_value", "unresolved_name_or_value"]);
  assert.equal(scoreExtraction('{"links":null}', ambiguous).error, "invalid_extraction");

  const temporal = source("S25");
  const [link] = temporal.links;
  const mixed = scoreExtraction(JSON.stringify({links: [
    {...link, source: "S26"},
    {...link, object: "Papír Dílna"},
    {...link, relation: "odnese"},
    {...link, validity: "Od roku 2025"},
    {...link, relation: "servis"},
    link,
    link,
  ]}), temporal);
  assert.equal(mixed.matched, 1);
  assert.equal(mixed.missing.length, 0);
  assert.equal(mixed.unexpected.length, 1);
  assert.deepEqual(mixed.rejected.map(({reason}) => reason), [
    "wrong_source", "unresolved_name_or_value", "relation_not_in_source", "validity_not_in_source", "duplicate_link",
  ]);
  assert.equal(mixed.correct, false);

  const cottage = source("S07");
  const [canonical] = cottage.links;
  const inflected = {...canonical, object: "chatě U Modřínu"};
  assert.ok(scoreExtraction(JSON.stringify({links: [inflected]}), cottage).correct);
  assert.deepEqual(scoreExtraction(JSON.stringify({links: [canonical, inflected]}), cottage).rejected, [
    {index: 1, reason: "duplicate_link"},
  ]);
});

test("only literal loopback HTTP /v1 endpoints are allowed", () => {
  assert.equal(localEndpoint("http://[::1]:8080/v1/").href, "http://[::1]:8080/v1/chat/completions");
  for (const url of [
    "http://127.1/v1", "http://2130706433/v1", "http://127.0.0.2/v1", "http://localhost/v1",
    "http://127.0.0.1.evil.example/v1", "http://127.0.0.1@evil.example/v1", "http://user@127.0.0.1/v1",
    "https://127.0.0.1/v1", "http://127.0.0.1:0/v1", "http://127.0.0.1/v1?proxy=1",
    "http://127.0.0.1/v1#part", "http://127.0.0.1/v1/../other", "http://127.0.0.1/v1\n",
  ]) {
    assert.throws(() => localEndpoint(url), {name: "Error"}, url);
  }
});

test("A and B use identical source text and prompts apart from the sourced link block", () => {
  const a = messagesFor("A", question("Q08"));
  const b = messagesFor("B", question("Q08"));
  assert.deepEqual(a.map(message => message.role), ["system", "system", "user"]);
  assert.deepEqual(a[0], b[0]);
  assert.deepEqual(a[2], b[2]);
  assert.ok(!a[1].content.includes("BEGIN MEMORY LINKS"));
  assert.equal(b[1].content.split("\nBEGIN MEMORY LINKS")[0], a[1].content);
  const memoryLines = a[1].content.split("\n").filter(line => line.startsWith("- "));
  assert.deepEqual(memoryLines, statements.map(({text}) => "- " + text));
  assert.ok(b[1].content.includes('"source":"S09"'));
  const extraction = messagesFor("C", source("S09"));
  const input = JSON.parse(extraction[1].content);
  assert.equal(input.source, "S09");
  assert.equal(input.statement, source("S09").text);
  assert.deepEqual(Object.keys(input), ["source", "statement", "knownNames"]);
  assert.ok(!extraction.some(message => message.content.includes(source("S08").text)));
});

async function fakeModel(t, handle) {
  const requests = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    requests.push({url: req.url, method: req.method, headers: req.headers, body});
    handle(body, res);
  });
  server.listen(0, "127.0.0.1");
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, "listening");
  return {requests, baseUrl: `http://127.0.0.1:${server.address().port}/v1`};
}

function completion(res, content, finishReason = "stop") {
  res.end(JSON.stringify({
    model: "fake-synthetic", choices: [{finish_reason: finishReason, message: {content}}],
  }));
}

test("all modes run against a fake local completion endpoint and report separate scores", async t => {
  const fake = await fakeModel(t, (body, res) => {
    const input = body.messages.at(-1).content;
    if (input.startsWith("{")) {
      const item = source(JSON.parse(input).source);
      completion(res, JSON.stringify({links: item.links}));
    } else {
      const item = questions.find(entry => entry.question === input);
      const variantB = body.messages[1].content.includes("BEGIN MEMORY LINKS");
      const answer = !variantB && item.id === "Q08"
        ? {status: "unknown", values: []}
        : {status: item.status, values: item.values.map(([value]) => value)};
      completion(res, JSON.stringify(answer));
    }
  });
  const result = await evaluate({baseUrl: fake.baseUrl});
  assert.equal(fake.requests.length, 90);
  assert.ok(fake.requests.every(item => item.url === "/v1/chat/completions" && item.method === "POST"));
  assert.ok(fake.requests.every(({body, headers}) =>
    body.temperature === 0 && body.chat_template_kwargs.enable_thinking === false && !headers.authorization));
  assert.equal(result.summary.A.correct, 29);
  assert.equal(result.summary.A.byKind.chain.correct, result.summary.A.byKind.chain.total - 1);
  assert.equal(result.summary.A.byHops[2].correct, result.summary.A.byHops[2].total - 1);
  assert.equal(result.summary.B.correct, 30);
  assert.equal(result.summary.C.correct, 30);
  assert.equal(result.summary.C.precision, 1);
  assert.equal(result.summary.C.recall, 1);
  assert.equal(result.summary.C.noLinks, 3);
  assert.deepEqual(result.servedModels, ["fake-synthetic"]);
  assert.ok(result.cases.every(entry => entry.latencyMs >= 0));
  assert.ok(result.summary.B.latencyMs.p95 >= result.summary.B.latencyMs.p50);
  assert.deepEqual(result.cases.find(entry => entry.id === "Q08").expected.evidence, ["S07", "S09"]);
});

test("local redirects, HTTP failures, deadlines, and invalid completions are reported without retries", async t => {
  const fake = await fakeModel(t, (body, res) => {
    const item = source(JSON.parse(body.messages.at(-1).content).source);
    switch (item.id) {
      case "S01": res.writeHead(307, {location: "/should-not-follow"}).end(); break;
      case "S02": res.writeHead(503).end("private backend error"); break;
      case "S03": res.end("invalid protocol body"); break;
      case "S04": completion(res, '{"links":[]}', "length"); break;
      case "S05": res.write('{"choices":'); break;
      case "S06": completion(res, "invalid extraction format"); break;
      default: completion(res, JSON.stringify({links: item.links}));
    }
  });
  const result = await evaluate({baseUrl: fake.baseUrl, modes: ["C"], timeoutMs: 300});
  assert.equal(fake.requests.length, 30);
  assert.ok(fake.requests.every(item => item.url === "/v1/chat/completions"));
  assert.deepEqual(result.summary.C.errors, {
    http_307: 1, http_503: 1, invalid_http_json: 1,
    incomplete_completion: 1, timeout: 1, invalid_extraction: 1,
  });
  assert.equal(result.summary.C.correct, 24);
  assert.equal(result.summary.C.noLinks, 3);
  assert.equal(result.summary.C.missing, 7);
  assert.ok(!JSON.stringify(result).includes("private backend error"));
});
