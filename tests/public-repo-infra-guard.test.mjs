import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";

// The repository is public: it must never name a real tailnet. Tailscale
// MagicDNS names look like <machine>.tail<hex>.ts.net; documentation and tests
// use placeholders such as <server>.<tailnet>.ts.net or lumi.example.ts.net.
const TAILNET_NAME = /\.tail[0-9a-f]{4,}\.ts\.net\b/i;

test("no tracked file names a real Tailscale tailnet", () => {
  const files = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" })
    .split("\0").filter(Boolean)
    .filter((file) => !/\.(png|jpe?g|gif|webp|ico|woff2?|ttf|otf|pdf|zip|sqlite)$/i.test(file));
  const offenders = [];
  for (const file of files) {
    let text;
    try { text = readFileSync(file, "utf8"); } catch { continue; }
    text.split("\n").forEach((line, index) => {
      if (TAILNET_NAME.test(line)) offenders.push(file + ":" + (index + 1));
    });
  }
  assert.deepEqual(offenders, []);
});

test("the guard recognises real tailnet names and accepts placeholders", () => {
  // Built at runtime so this file never contains a matching literal itself.
  assert.equal(TAILNET_NAME.test("https://host." + "tail" + "1a2b3c.ts.net:8443"), true);
  assert.equal(TAILNET_NAME.test("https://<server>.<tailnet>.ts.net:8443"), false);
  assert.equal(TAILNET_NAME.test("https://lumi.example.ts.net"), false);
});
