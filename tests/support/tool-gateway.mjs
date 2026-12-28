import { after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

export const directory = mkdtempSync(join(tmpdir(), "lumi-tool-gateway-"));
const keys = [
  "AI_EXECUTIVE_DATA_DIR", "AI_EXECUTIVE_TOOL_GATEWAY", "AI_EXECUTIVE_CONNECTORS_FILE",
  "AI_EXECUTIVE_TOOL_WRITES", "AI_PROVIDER", "LOCAL_AI_BASE_URL", "LOCAL_AI_MODEL", "OPENAI_API_KEY",
];
const original = Object.fromEntries(keys.map(key => [key, process.env[key]]));
const realFetch = globalThis.fetch;
process.env.AI_EXECUTIVE_DATA_DIR = directory;

export const { loadToolGateway } = await import("../../lib/tool-gateway.ts");
export const { getDatabase } = await import("../../lib/server-store.ts");
export const token = "synthetic-bearer-canary-123";
export const tokenFile = join(directory, "read-token");
export const configFile = join(directory, "connectors.json");
writeFileSync(tokenFile, token + "\n", { mode: 0o600 });

export const schema = {
  type: "object", properties: { count: { type: "integer", minimum: 1, maximum: 3 } },
  required: ["count"], additionalProperties: false,
};
const proposedSchema = { type: "object", additionalProperties: false };
export const proposalTools = [{ name: "demo.propose", argumentsSchema: proposedSchema }];
export const request = () => new Request("http://audit.invalid/synthetic");
export const readTool = (name = "demo.read_items", maxResultBytes = 512) => ({
  name, permission: "read", argumentsSchema: schema, maxResultBytes,
});
export const modelNames = session => session.modelTools().map(tool => tool.function.name);

export async function listen(handler) {
  const server = createServer(handler);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}/mcp`,
    async close() {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    },
  };
}

export async function fixture(t, options = {}) {
  const accepts = options.accepts ?? (authorization => authorization === "Bearer " + token);
  const calls = [];
  let lists = 0;
  let requests = 0;
  const http = await listen(async (req, res) => {
    requests++;
    if (!accepts(req.headers.authorization)) {
      res.writeHead(401).end();
      return;
    }
    const server = new Server({ name: "synthetic-demo", version: "1.0.0" }, { capabilities: { tools: {} } });
    server.setRequestHandler(ListToolsRequestSchema, () => {
      lists++;
      const names = options.offered ?? ["read_items", "demo.read_items", "extra", "propose"];
      // Discovery supplies names only. Lumi ignores this permissive schema.
      return { tools: names.map(name => ({ name, inputSchema: { type: "object" } })) };
    });
    server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
      calls.push(params);
      return options.result ? await options.result(params) : { content: [{ type: "text", text: "Tři fiktivní položky." }] };
    });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await server.connect(transport);
    try {
      await transport.handleRequest(req, res);
    } finally {
      await server.close();
    }
  });
  t.after(() => http.close());
  return { url: http.url, calls, lists: () => lists, requests: () => requests };
}

export function configure(url, overrides = {}) {
  process.env.AI_PROVIDER = "local";
  process.env.AI_EXECUTIVE_TOOL_GATEWAY = "1";
  process.env.AI_EXECUTIVE_CONNECTORS_FILE = configFile;
  process.env.LOCAL_AI_BASE_URL = "http://model.invalid/v1";
  process.env.LOCAL_AI_MODEL = "fixture_model";
  process.env.OPENAI_API_KEY = "synthetic-unused-key";
  writeFileSync(configFile, JSON.stringify({
    connectors: [{ id: "demo", url, tokenFile, enabled: true, dailyLimit: 20,
      tools: [readTool()], ...overrides }],
  }));
}

export async function open(t, gateway = loadToolGateway(), proposalDefinitions = [], timeout = 5_000) {
  const signal = AbortSignal.timeout(timeout);
  const session = await gateway.openRequest(request(), { signal, expired: () => signal.aborted }, proposalDefinitions);
  t.after(() => session?.close());
  return session;
}

export function read(session, args = { count: 1 }) {
  return session.call("demo__read_items", args, Buffer.byteLength(JSON.stringify(args)));
}

export function resetUsage() {
  getDatabase().exec("DELETE FROM tool_gateway_daily_usage; DELETE FROM security_events;");
}

export function captureErrors(t) {
  const errors = [];
  const previous = console.error;
  console.error = (...args) => errors.push(args);
  t.after(() => { console.error = previous; });
  return errors;
}

export function mockModel(t, handler) {
  const requests = [];
  globalThis.fetch = async (target, options) => {
    assert.equal(options.cache, "no-store");
    if (String(target).startsWith("http://127.0.0.1:")) return realFetch(target, options);
    assert.equal(String(target), "http://model.invalid/v1/chat/completions");
    assert.equal(options.redirect, "error");
    assert.equal(options.headers.authorization, undefined);
    const body = JSON.parse(options.body);
    assert.equal(body.model, "fixture_model");
    assert.equal(body.temperature, 0);
    assert.deepEqual(body.chat_template_kwargs, { enable_thinking: false });
    requests.push(body);
    return handler(body, requests.length, options.signal);
  };
  t.after(() => { globalThis.fetch = realFetch; });
  return requests;
}

export function chat(finish_reason, message) {
  return Response.json({ choices: [{ finish_reason, message: { role: "assistant", ...message } }] });
}

export function call(name, id, args = "{}") {
  return { id, type: "function", function: { name, arguments: args } };
}

after(() => {
  getDatabase().close();
  rmSync(directory, { recursive: true, force: true });
  for (const key of keys) {
    if (original[key] === undefined) delete process.env[key];
    else process.env[key] = original[key];
  }
});
