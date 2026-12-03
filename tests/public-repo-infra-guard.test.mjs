import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";

// The repository is public: it must never name a real tailnet host. Any
// MagicDNS name (<machine>.<tailnet>.ts.net, including custom tailnet names)
// is rejected unless it is a reserved example; documentation uses
// placeholders such as <server>.<tailnet>.ts.net and tests lumi.example.ts.net.
const TS_NET_NAME = /\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.ts\.net\b/gi;
const EXAMPLE = /(?:^|\.)example\.ts\.net$/i;
const BINARY = /\.(png|jpe?g|gif|webp|ico|woff2?|ttf|otf|pdf|zip|gz|sqlite)$/i;

function realTailnetNames(line) {
  return (line.match(TS_NET_NAME) ?? []).filter((name) => !EXAMPLE.test(name));
}

test("no tracked file names a real Tailscale host", () => {
  const files = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" })
    .split("\0").filter((file) => file && !BINARY.test(file));
  assert.ok(files.length > 100, "git ls-files returned too few files");
  const offenders = [];
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    if (text.includes("\0")) continue; // binary content under an unlisted extension
    text.split("\n").forEach((line, index) => {
      if (realTailnetNames(line).length) offenders.push(file + ":" + (index + 1));
    });
  }
  assert.deepEqual(offenders, []);
});

test("the guard recognises real tailnet names and accepts placeholders", () => {
  // Built at runtime so this file never contains a matching literal itself.
  const ts = "." + "ts" + ".net";
  assert.deepEqual(realTailnetNames("https://host.tail1a2b3c" + ts + ":8443"), ["host.tail1a2b3c" + ts]);
  assert.deepEqual(realTailnetNames("https://box.acme-home" + ts), ["box.acme-home" + ts]);
  assert.deepEqual(realTailnetNames("https://<server>.<tailnet>.ts.net:8443"), []);
  assert.deepEqual(realTailnetNames("https://lumi.example.ts.net and lumi-test.example.ts.net"), []);
  assert.deepEqual(realTailnetNames("a strict `*.ts.net` name"), []);
});
