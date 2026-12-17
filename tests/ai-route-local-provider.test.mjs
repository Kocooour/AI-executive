// Synthetic integration: POST /api/ai -> planAIRequest -> real local HTTP model.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";

const dataDir = mkdtempSync(path.join(os.tmpdir(), "lumi-ai-local-"));
process.env.AI_EXECUTIVE_DATA_DIR = dataDir;
after(() => rmSync(dataDir, { recursive: true, force: true }));

const { createSessionToken, sessionCookieName } = await import("./support/owner-session-test-cookie.mjs");
const { POST } = await import("../app/api/ai/route.ts");
const { LOCAL_AI_UNAVAILABLE } = await import("../lib/server-ai-provider.ts");

const KEYS = ["NODE_ENV", "AI_EXECUTIVE_AUTH_ENABLED", "AI_EXECUTIVE_PASSWORD_HASH", "AI_EXECUTIVE_SESSION_SECRET",
  "AI_PROVIDER", "LOCAL_AI_BASE_URL", "LOCAL_AI_MODEL", "OPENAI_API_KEY", "HERMES_AI_ENABLED", "HERMES_BRIDGE_TOKEN"];
const validHash = "scrypt:" + Buffer.alloc(16, 7).toString("base64url") + ":" + Buffer.alloc(64, 8).toString("base64url");
const endpoint = "https://lumi.invalid/api/ai";

async function withLocal(baseUrl, callback) {
  const old = KEYS.map((k) => process.env[k]);
  const oldFetch = globalThis.fetch;
  const outside = [];
  try {
    Object.assign(process.env, {
      NODE_ENV: "production", AI_EXECUTIVE_AUTH_ENABLED: "true", AI_EXECUTIVE_PASSWORD_HASH: validHash,
      AI_EXECUTIVE_SESSION_SECRET: "test-only-owner-cookie-secret-opaque-42-characters",
      AI_PROVIDER: "local", LOCAL_AI_BASE_URL: baseUrl, OPENAI_API_KEY: "cloud-key", HERMES_AI_ENABLED: "true",
      HERMES_BRIDGE_TOKEN: "hermes-token",
    });
    delete process.env.LOCAL_AI_MODEL;
    // Real network to the loopback model; anything else is recorded and refused.
    globalThis.fetch = (url, options) => {
      if (!String(url).startsWith(baseUrl)) { outside.push(String(url)); throw new Error("egress blocked in test"); }
      return oldFetch(url, options);
    };
    await callback(outside);
  } finally {
    globalThis.fetch = oldFetch;
    KEYS.forEach((k, i) => { if (old[i] === undefined) delete process.env[k]; else process.env[k] = old[i]; });
  }
}

const ask = (content) => POST(new Request(endpoint, {
  method: "POST",
  headers: { cookie: sessionCookieName + "=" + createSessionToken(), origin: "https://lumi.invalid",
    "content-type": "application/json" },
  body: JSON.stringify({ messages: [{ role: "user", content }], workspaceId: "personal", writeWorkspaceId: "personal" }),
}));

function listen(handler) {
  return new Promise((resolve) => { const s = http.createServer(handler); s.listen(0, "127.0.0.1", () => resolve(s)); });
}

test("Lumi Chat answers from the local model with the calendar, and nothing goes to the cloud", async () => {
  const seen = [];
  const model = await listen((req, res) => {
    let body = ""; req.on("data", (c) => { body += c; });
    req.on("end", () => {
      seen.push(JSON.parse(body));
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ choices: [{ finish_reason: "stop", message: { role: "assistant", content: "<think>\n</think>\n\nPříští úterý je 22. 12." } }] }));
    });
  });
  try {
    await withLocal(`http://127.0.0.1:${model.address().port}/v1`, async (outside) => {
      const response = await ask("Jaké datum bude příští úterý?");
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { message: "Příští úterý je 22. 12.", provider: "local" });
      assert.equal(seen.length, 1);
      assert.equal(seen[0].model, "default_model");
      assert.match(seen[0].messages[0].content, /Kalendář dalších dnů: .*úterý \d{4}-\d{2}-\d{2}/);
      assert.match(seen[0].messages[1].content, /Jaké datum bude příští úterý\?/);
      assert.deepEqual(outside, []);
    });
  } finally { model.close(); }
});

test("model outage: a clear message, no cloud fallback, deterministic actions still work", async () => {
  const model = await listen((req, res) => { res.statusCode = 503; res.end(); });
  try {
    await withLocal(`http://127.0.0.1:${model.address().port}/v1`, async (outside) => {
      const response = await ask("Jaké datum bude příští úterý?");
      assert.equal(response.status, 200);
      const body = await response.json();
      assert.deepEqual(body, { message: LOCAL_AI_UNAVAILABLE, provider: "local" });
      assert.equal(JSON.stringify(body).includes("127.0.0.1"), false, "no endpoint in the reply");
      const planned = await (await ask("Přidej úkol Zavolat Petrovi")).json();
      assert.ok(planned.proposal, "deterministic planner keeps working");
      assert.deepEqual(outside, []);
    });
  } finally { model.close(); }
});
