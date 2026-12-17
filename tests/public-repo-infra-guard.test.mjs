import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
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

function redactPath(file) {
  return file.replace(TS_NET_NAME, (name) => EXAMPLE.test(name) ? name : "[redacted-tailnet]");
}

function trackedFiles(cwd) {
  return execFileSync("git", ["ls-files", "-z"], { cwd, encoding: "utf8" })
    .split("\0").filter(Boolean);
}

function scanTrackedFiles(cwd, files) {
  const offenders = [];
  for (const file of files) {
    const safePath = redactPath(file);
    if (realTailnetNames(file).length) offenders.push(safePath + ":path");
    if (BINARY.test(file)) continue;
    const text = readFileSync(join(cwd, file), "utf8");
    if (text.includes("\0")) continue;
    text.split("\n").forEach((line, index) => {
      if (realTailnetNames(line).length) offenders.push(safePath + ":" + (index + 1));
    });
  }
  return offenders;
}

test("no tracked file names or contents name a real Tailscale host", () => {
  const cwd = process.cwd();
  const files = trackedFiles(cwd);
  assert.ok(files.length > 100, "git ls-files returned too few files");
  assert.deepEqual(scanTrackedFiles(cwd, files), []);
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

test("tracked paths are checked before binary exclusion and redacted in diagnostics", () => {
  const cwd = mkdtempSync(join(tmpdir(), "lumi-infra-guard-"));
  const host = "box.acme-home" + "." + "ts" + ".net";
  try {
    execFileSync("git", ["init", "-q"], { cwd });
    for (const [file, content] of [
      [host + ".png", Buffer.from([0, 1])],
      [host + "/clean.txt", "clean"],
      [host + "/content.txt", host],
      ["safe.txt", host],
      ["lumi.example.ts.net.txt", "clean"],
    ]) {
      mkdirSync(dirname(join(cwd, file)), { recursive: true });
      writeFileSync(join(cwd, file), content);
    }
    writeFileSync(join(cwd, host + ".untracked"), "clean");
    execFileSync("git", ["add", "--", host + ".png", host, "safe.txt", "lumi.example.ts.net.txt"], { cwd });
    const offenders = scanTrackedFiles(cwd, trackedFiles(cwd));
    assert.deepEqual(offenders.sort(), [
      "[redacted-tailnet].png:path",
      "[redacted-tailnet]/clean.txt:path",
      "[redacted-tailnet]/content.txt:path",
      "[redacted-tailnet]/content.txt:1",
      "safe.txt:1",
    ].sort());
    assert.ok(!JSON.stringify(offenders).includes(host));
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
