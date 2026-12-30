import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  directory, token, tokenFile, configFile, request, readTool, modelNames, fixture, configure, read,
  resetUsage, captureErrors, mockModel, chat, call, loadToolGateway,
} from "./support/tool-gateway.mjs";
import { completeLocalOnlyWithTools, runConfirmedWrites } from "../lib/server-ai-provider.ts";

const writeToken = "synthetic-write-canary-456";
const SEPARATELY = "Na údaje se mě prosím zeptej zvlášť.";
const NOTHING = "Nic jsem teď neprovedla ani nezměnila.";

/** One read connector and one write connector, both offered for the same word. */
async function writeFixture(t, options = {}) {
  resetUsage();
  const reader = await fixture(t);
  const writer = await fixture(t, {
    offered: ["switch"], accepts: value => value === "Bearer " + writeToken,
    result: ({ arguments: { count } }) => ({ content: [{ type: "text", text: `Přepnuto: ${count}.` }] }), ...options,
  });
  const writeTokenFile = join(directory, "write-token");
  writeFileSync(writeTokenFile, writeToken, { mode: 0o600 });
  configure(reader.url);
  const write = { id: "act", url: writer.url, tokenFile: writeTokenFile, enabled: true, dailyLimit: 20,
    offerWhen: ["přepni*"], tools: [{ ...readTool("act.switch"), permission: "write" }], ...options.connector };
  const { connectors } = JSON.parse(readFileSync(configFile, "utf8"));
  writeFileSync(configFile, JSON.stringify({ connectors: [...connectors, write] }));
  process.env.AI_EXECUTIVE_TOOL_WRITES = options.writes ?? "1";
  t.after(() => { delete process.env.AI_EXECUTIVE_TOOL_WRITES; });
  const gateway = loadToolGateway();
  return { gateway, reader, writer, async ask(...questions) {
    const signal = AbortSignal.timeout(5_000);
    const session = await gateway.openRequest(request(), { signal, expired: () => signal.aborted }, [], questions);
    t.after(() => session.close());
    return session;
  } };
}

const flip = (session, count = 1) => session.call("act__switch", { count }, 11);

test("write tools need the second switch, their own connector and an explicit request", async t => {
  const { writer, ask } = await writeFixture(t);
  assert.deepEqual(modelNames(await ask("Přepni to.")), ["act__switch", "demo__read_items"]);
  for (const questions of [["Co je nového?"], ["Přepni to.", "A co je nového?"], []]) {
    const session = await ask(...questions);
    assert.deepEqual(modelNames(session), ["demo__read_items"]);
    assert.equal(session.writeTopic, false);
    assert.equal((await flip(session)).content, "tool_unavailable");
  }
  const late = await ask("Přepni to.");
  delete process.env.AI_EXECUTIVE_TOOL_WRITES;
  assert.equal((await flip(late)).content, "tool_unavailable");
  assert.equal(writer.calls.length, 0);

  const off = await writeFixture(t, { writes: "" });
  assert.deepEqual(modelNames(await off.ask("Přepni to.")), ["demo__read_items"]);
  assert.equal(off.writer.requests(), 0);

  captureErrors(t);
  const write = { ...readTool("act.switch"), permission: "write" };
  for (const connector of [{ offerWhen: undefined }, { tools: [write, readTool("act.look")] }, { tools: [{ ...write, permission: "admin" }] },
    { tools: [{ ...write, argumentsSchema: { ...write.argumentsSchema, additionalProperties: true } }] }]) {
    assert.equal((await writeFixture(t, { connector })).gateway, null);
  }
});

test("a write is refused after external data, runs once and always has a receipt", async t => {
  const { writer, ask } = await writeFixture(t);
  const session = await ask("Přepni to.");
  assert.deepEqual(await flip(session), { content: "Přepnuto: 1.", receipt: "Přepnuto: 1." });
  assert.deepEqual(await flip(session), { content: "already_done" });
  assert.equal((await flip(session, 9)).receipt, "Povel se neprovedl.");
  assert.equal((await read(session)).content.startsWith("<external_tool_data"), true);
  assert.deepEqual(modelNames(session), []);
  assert.equal(writer.calls.length, 1);

  const tainted = await ask("Přepni to.");
  await read(tainted);
  assert.deepEqual(modelNames(tainted), ["demo__read_items"]);
  assert.deepEqual(await flip(tainted, 2), { content: "tool_unavailable", receipt: "Povel se neprovedl." });
  assert.equal(writer.calls.length, 1);

  for (const result of [
    () => { throw new Error("lost"); }, () => ({ isError: true, content: [{ type: "text", text: "x" }] }),
    () => ({ content: [] }), () => ({ content: [{ type: "text", text: "a".repeat(501) }] }),
    () => ({ content: [{ type: "text", text: writeToken }] }),
  ]) {
    const broken = await writeFixture(t, { result });
    assert.deepEqual(await flip(await broken.ask("Přepni to.")),
      { content: "connector_failed", receipt: "Nevím, jestli se povel provedl, radši to zkontroluj." });
  }
});

test("a write runs only when the message names its arguments", async t => {
  const schema = values => ({ type: "object", additionalProperties: false, required: ["place"],
    properties: { place: { type: "string", ...(values && { enum: values }) } } });
  const tool = (namedBy, values = ["Shed", "Attic"], more = {}) =>
    ({ tools: [{ ...readTool("act.switch"), permission: "write", argumentsSchema: schema(values), namedBy, ...more }] });
  const named = { place: { Shed: ["kůln*", "bouda"], Attic: ["půd*"] } };
  const optional = tool(named);
  optional.tools[0].argumentsSchema.required = [];
  const { writer, ask } = await writeFixture(t, { connector: tool(named),
    result: ({ arguments: { place } }) => ({ content: [{ type: "text", text: `Přepnuto: ${place}.` }] }) });
  const go = async (question, place) => (await (await ask(question)).call("act__switch", { place }, 20)).receipt;
  assert.equal(await go("Přepni to v garáži.", "Shed"), "Povel se neprovedl, z tvé zprávy nepoznám, čeho se má týkat.");
  assert.equal(await go("Přepni to na boudách.", "Shed"), "Povel se neprovedl, z tvé zprávy nepoznám, čeho se má týkat.");
  assert.equal(writer.calls.length, 0);
  assert.equal(await go("prepni to v KULNE", "Shed"), "Přepnuto: Shed.");
  assert.equal(await go("Přepni to na půdě", "Attic"), "Přepnuto: Attic.");
  assert.match(await go("Přepni to v kůlně, ne na půdě.", "Attic"), /nepoznám/);
  assert.equal(await go("Přepni to v kůlně, ne na půdě.", "Shed"), "Přepnuto: Shed.");
  // Only the last message counts.
  const session = await ask("Přepni to v kůlně.", "Přepni to.");
  assert.match((await session.call("act__switch", { place: "Shed" }, 20)).receipt, /nepoznám/);

  captureErrors(t);
  for (const connector of [optional, tool({ place: { Shed: ["bouda"] } }), tool({ other: named.place }), tool(named, null), tool({}),
    tool({ place: { ...named.place, Cave: ["jeskyně"] } }), tool({ place: { ...named.place, Attic: ["*"] } }), tool({ place: { ...named.place, Attic: [] } }),
    tool({ place: { ...named.place, Attic: { none: ["půd*"] } } }), tool({ place: { ...named.place, Attic: { all: [] } } })]) {
    assert.equal((await writeFixture(t, { connector })).gateway, null);
  }
});

test("several arguments must be named together", async t => {
  const connector = { dailyLimit: 100, offerWhen: ["zapni", "vypni", "vypnout", "přines"], tools: [{ ...readTool("act.switch"), permission: "write",
    argumentsSchema: { type: "object", additionalProperties: false, required: ["place", "state"], properties: {
      place: { type: "string", enum: ["Shed", "Attic", "Cave"] }, state: { type: "string", enum: ["on", "off"] } } },
    namedBy: { place: { Shed: ["kůln*"], Attic: ["půd*"], Cave: ["jeskyn*"] }, state: { on: ["zapn*"], off: ["vypn*"] } } }] };
  const { writer, ask } = await writeFixture(t, { connector, result: () => ({ content: [{ type: "text", text: "Hotovo." }] }) });
  const allowed = async question => {
    const passed = [];
    for (const place of ["Shed", "Attic", "Cave"]) for (const state of ["on", "off"]) {
      const { receipt } = await (await ask(question)).call("act__switch", { place, state }, 40);
      if (receipt === "Hotovo.") passed.push(`${place} ${state}`);
      else assert.match(receipt, /nepoznám/);
    }
    return passed.join(", ");
  };
  for (const [question, expected] of [
    ["Zapni v kůlně.", "Shed on"],
    ["Zapni v kůlně a vypni na půdě.", "Shed on, Attic off"],
    ["V kůlně zapni, na půdě vypni", "Shed on, Attic off"],
    ["Vypni v kůlně, na půdě a v jeskyni.", "Shed off, Attic off, Cave off"],
    ["V kůlně i na půdě vypni a v jeskyni zapni", "Shed off, Attic off, Cave on"],
    ["Můžeš vypnout, prosím, v kůlně?", "Shed off"],
    // Another request takes the word, but not the place.
    ["Vypni v kůlně a zapni rádio.", "Shed off"],
    ["Vypni v kůlně a na půdě a přines vodu.", "Shed off, Attic off"],
    ["Přines vodu a na půdu.", ""],
    // Unclear, so only the clear part is done.
    ["Vypni v kůlně a na půdě a zapni v jeskyni.", "Shed off, Cave on"],
    ["zapni v kůlně vypni na půdě", ""],
    ["Vypni v kůlně, ne na půdě.", "Shed off"],
    ["Vypni v kůlně kromě půdy", ""],
    ["Nevypínej v kůlně a na půdě, vypni v jeskyni.", "Cave off"],
    ["Nezapni v kůlně, zapni na půdě.", "Attic on"],
    ["Nemůžeš vypnout v kůlně?", "Shed off"],
    ["Nezapomeň vypnout v kůlně.", "Shed off"],
    ["vypni v kůlně zapni rádio", ""],
  ]) assert.equal(await allowed(question), expected, question);
  assert.equal(writer.calls.length, 22);
});

test("a part of a place is not mistaken for the whole", async t => {
  const connector = { offerWhen: ["zapni", "vypni"], tools: [{ ...readTool("act.switch"), permission: "write",
    argumentsSchema: { type: "object", additionalProperties: false, required: ["place"], properties: {
      place: { type: "string", enum: ["Shed", "Shed lamp 1", "Shed lamp 2"] } } },
    namedBy: { place: { Shed: { all: [["kůln*"]], none: ["lamp*"] },
      "Shed lamp 1": { all: [["kůln*"], ["lamp*"], ["1", "prvn*"]] }, "Shed lamp 2": { all: [["kůln*"], ["lamp*"], ["2", "druh*"]] } } } }] };
  const { ask } = await writeFixture(t, { connector, result: () => ({ content: [{ type: "text", text: "Hotovo." }] }) });
  for (const [question, expected] of [["Zapni v kůlně.", ["Shed"]], ["Zapni v kůlně lampu 1.", ["Shed lamp 1"]],
    ["Zapni druhou lampu v kůlně", ["Shed lamp 2"]], ["Zapni lampu v kůlně.", []], ["Zapni v kůlně, jen lampu.", []], ["Zapni lampu 1.", []]]) {
    const passed = [];
    for (const place of ["Shed", "Shed lamp 1", "Shed lamp 2"]) {
      if ((await (await ask(question)).call("act__switch", { place }, 30)).receipt === "Hotovo.") passed.push(place);
    }
    assert.deepEqual(passed, expected, question);
  }
});

test("the answer about an action comes from its receipt, never from the model", async t => {
  const { writer } = await writeFixture(t);
  // The provider uses the gateway created at first use, with the configuration of this test.
  const several = "Přepni jedno a přepni druhé.";
  const ask = async (scope, question, ...replies) => {
    const errors = captureErrors(scope);
    const requests = mockModel(scope, (_body, round) => replies[Math.min(round, replies.length) - 1]());
    const result = await completeLocalOnlyWithTools(
      [{ role: "system", content: "Zadání." }, { role: "user", content: question }], request());
    return { ...result, requests, errors };
  };
  const say = content => () => chat("stop", { content });
  let id = 0;
  const use = (...counts) => () => chat("tool_calls", { tool_calls:
    counts.map(count => call(count ? "act__switch" : "demo__read_items", `c${++id}`, `{"count":${count || 1}}`)) });
  const cases = [
    ["one action", [use(1), say("Přepnula jsem všechno na světě.")], "Přepnuto: 1."],
    ["two actions", [use(1, 2), say("Hotovo.")], "Přepnuto: 1.\nPřepnuto: 2."],
    ["corrected arguments", [use(9), use(3), say("Hotovo.")], "Přepnuto: 3."],
    ["one of two refused", [use(1, 9), say("Hotovo, obojí.")], "Přepnuto: 1.\nPovel se neprovedl."],
    ["refused first, in one turn", [use(9, 1), say("Hotovo, obojí.")], "Přepnuto: 1.\nPovel se neprovedl."],
    ["refused first, then another request", [use(9), use(1), say("Hotovo, obojí.")], "Přepnuto: 1.\nPovel se neprovedl.", several],
    ["refused second, after another request", [use(1), use(9), say("Hotovo, obojí.")], "Přepnuto: 1.\nPovel se neprovedl.", several],
    ["action and data", [use(1), use(0), say("Jsou tam tři položky.")], "Přepnuto: 1.\n" + SEPARATELY],
    ["model fails after the action", [use(1), () => new Response(null, { status: 500 })], "Přepnuto: 1."],
    ["claimed without a call", [say("Přepnula jsem to.")], NOTHING],
    ["claimed after reading", [use(0), say("Přepnula jsem to.")], NOTHING + " " + SEPARATELY],
    ["model fails before the action", [say("Přepnuto."), () => new Response(null, { status: 500 })], NOTHING],
    ["refused and claimed", [say("Neumím to přepnout, ale už jsem to udělala.")], NOTHING],
    ["refused", [say("Neumím přepnout projekt.")], "Neumím přepnout projekt."],
  ];
  for (const [name, replies, expected, question = "Přepni to."] of cases) {
    await t.test(name, async scope => {
      const result = await ask(scope, question, ...replies);
      assert.equal(result.ok, true);
      assert.equal(result.message, expected);
      assert.match(result.requests[0].messages[0].content, /^Zadání\.\nVýjimka ze zákazu změn/);
    });
  }
  await t.test("a spoken action waits for a yes and then runs as shown", async scope => {
    const spoken = async (inner, ...replies) => {
      mockModel(inner, (_body, round) => replies[Math.min(round, replies.length) - 1]());
      return completeLocalOnlyWithTools([{ role: "system", content: "Zadání." }, { role: "user", content: "Přepni to." }],
        request(), { confirmWrites: true });
    };
    const before = writer.calls.length;
    const result = await spoken(scope, use(9), use(1, 2, 1), say("Přepnula jsem to."));
    assert.equal(result.message, "Mám provést tohle? count: 1; count: 2. Napiš „ano“, platí to 10 minut.");
    assert.deepEqual(result.pending.map(item => item.arguments), ['{"count":1}', '{"count":2}']);
    assert.ok(!result.acted);
    assert.equal(result.incomplete, false);
    assert.equal(writer.calls.length, before);
    assert.equal(await runConfirmedWrites(result.pending, "Přepni to.", request(), () => true), "Přepnuto: 1.\nPřepnuto: 2.");
    assert.equal(writer.calls.length, before + 2);
    // The right to write may end between two of them. What was done keeps its receipt.
    let allowed = 1;
    assert.equal(await runConfirmedWrites(result.pending, "Přepni to.", request(), () => allowed-- > 0), "Přepnuto: 1.\nPovel se neprovedl.");
    assert.equal(writer.calls.length, before + 3);
    // The second switch still decides when the yes comes.
    delete process.env.AI_EXECUTIVE_TOOL_WRITES;
    assert.equal(await runConfirmedWrites(result.pending, "Přepni to.", request(), () => true), "Povel se neprovedl.\nPovel se neprovedl.");
    process.env.AI_EXECUTIVE_TOOL_WRITES = "1";
    assert.equal(writer.calls.length, before + 3);
  });
  for (const [name, rounds, incomplete, question = "Přepni to."] of [
    ["refused last", [use(1, 9)], true], ["refused first", [use(9, 1)], true], ["one of two corrected", [use(9, 9), use(1)], true],
    ["another tool that does not exist", [() => chat("tool_calls", { tool_calls:
      [call("act__switch", "u1", '{"count":1}'), call("act__unknown", "u2", "{}")] })], true],
    ["corrected later", [use(9, 1), use(2)], false], ["corrected at the second try", [use(9), use(9), use(1)], false],
    ["another request after a refused one", [use(9), use(1)], true, several],
  ]) {
    await t.test(`a plan knows what is missing: ${name}`, async scope => {
      const replies = [...rounds, say("Hotovo.")];
      mockModel(scope, (_body, round) => replies[Math.min(round, replies.length) - 1]());
      const result = await completeLocalOnlyWithTools([{ role: "system", content: "Zadání." }, { role: "user", content: question }],
        request(), { confirmWrites: true });
      assert.ok(result.pending.length);
      assert.equal(result.incomplete, incomplete);
    });
  }
  await t.test("a spoken action is shown as it would run", async scope => {
    const text = { type: "object", additionalProperties: false, properties: { note: { type: "string" } }, required: ["note"] };
    const tool = name => ({ ...readTool(name), permission: "write", argumentsSchema: text });
    const { gateway } = await writeFixture(scope, { offered: ["switch", "other"], connector: { tools: [tool("act.switch"), tool("act.other")] } });
    const signal = AbortSignal.timeout(5_000);
    const session = await gateway.openRequest(request(), { signal, expired: () => signal.aborted }, [], ["Přepni to."], true);
    scope.after(() => session.close());
    assert.deepEqual(await session.call("act__other", { note: "do 2026-12-30 **vše**" }, 30),
      { content: "waiting_for_confirmation", pending: "act.other (note: do 2026-12-30 **vše**)" });
    assert.equal((await session.call("act__other", { note: "x\u202ey" }, 30)).receipt, "Povel se neprovedl.");
  });
  await t.test("a read-only request leaves the write connector out but keeps what was read", async scope => {
    const before = writer.requests();
    for (const [replies, expected] of [
      [[use(0), say("Je zapnuto.")], `${NOTHING} Je zapnuto.`],
      [[use(1), say("Přepnula jsem to.")], NOTHING],
      [[say("Podle plánu je zapnuto.")], `${NOTHING} Podle plánu je zapnuto.`],
    ]) {
      const requests = mockModel(scope, (_body, round) => replies[Math.min(round, replies.length) - 1]());
      const result = await completeLocalOnlyWithTools([{ role: "system", content: "Zadání." }, { role: "user", content: "Přepni to." }],
        request(), { readOnly: true });
      assert.equal(result.message, expected);
      assert.equal(result.pending, undefined);
      assert.equal(requests[0].messages[0].content, "Zadání.");
      assert.deepEqual(requests[0].tools.map(tool => tool.function.name), ["demo__read_items"]);
    }
    assert.equal(writer.requests(), before);
  });
  await t.test("other questions keep the read-only prompt", async scope => {
    const result = await ask(scope, "Co je nového?", say("Nic."));
    assert.equal(result.message, "Nic.");
    assert.equal(result.requests[0].messages[0].content, "Zadání.");
  });
  assert.ok(writer.calls.length > 0);
});
