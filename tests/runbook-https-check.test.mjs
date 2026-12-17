import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const doc = readFileSync("docs/PRECHOD-SYSTEMOVY-UCET.md", "utf8");
const deploy = readFileSync("deployment/deploy-safe.sh", "utf8");
function block(label) {
  const start = "# BEGIN RUNBOOK " + label + "\n";
  const end = "# END RUNBOOK " + label;
  assert.equal(doc.split(start).length, 2);
  assert.equal(doc.split(end).length, 2);
  return doc.split(start)[1].split(end)[0];
}
const step8 = block("HTTPS CHECK");
const step9 = block("ROLLBACK HTTPS AND INTEGRITY CHECK");

// The runbook targets the production system Node. Actions uses setup-node
// outside /usr/bin. Adapt only that executable in the synthetic harness.
function executableSnippet(snippet) {
  const command = "/usr/bin/node -e";
  assert.equal(snippet.split(command).length, 2);
  return snippet.replace(command, '"$RUNBOOK_TEST_NODE" -e');
}

test("runbook resolvers exactly match the reviewed deployment resolver", () => {
  const resolver = /^resolve_https_base\(\) \{\n[\s\S]*?^\}$/m;
  assert.ok(deploy.match(resolver));
  for (const snippet of [step8, step9]) {
    assert.equal(snippet.match(resolver)?.[0], deploy.match(resolver)[0]);
  }
});

for (const scenario of ["valid", "malformed", "nonzero", "timeout", "curl-failure"]) {
  test("runbook HTTPS checks and rollback integrity: " + scenario, () => {
    const cwd = mkdtempSync(join(tmpdir(), "lumi-runbook-"));
    try {
      // Synthetic timeout shim asserts the deadline and simulates its exit code.
      writeFileSync(join(cwd, "timeout"), [
        "#!/bin/sh",
        '[ "$1" = 15 ] || exit 99',
        "shift",
        'if [ "$SCENARIO" = timeout ] && [ "$2" = status ]; then exit 124; fi',
        'exec "$@"',
      ].join("\n") + "\n", { mode: 0o700 });
      writeFileSync(join(cwd, "tailscale"), [
        "#!/bin/sh",
        'if [ "$*" = "serve status" ]; then echo "127.0.0.1:3000"; exit 0; fi',
        '[ "$*" = "status --json" ] || exit 98',
        'if [ "$SCENARIO" = malformed ]; then echo "not-json"; exit 0; fi',
        "echo '{\"Self\":{\"DNSName\":\"lumi.example.ts.net.\"}}'",
        'if [ "$SCENARIO" = nonzero ]; then exit 7; fi',
        "exit 0",
      ].join("\n") + "\n", { mode: 0o700 });
      const common = [
        'code() { printf "%s\\n" "$1" >> "$FIXTURE/requests"; case "$1" in https://lumi.example.ts.net:8443/api/store) echo 401;; https://lumi.example.ts.net:8443/api/auth/status|https://lumi.example.ts.net:8443/) echo 200;; *) return 99;; esac; [ "$SCENARIO" != curl-failure ]; }',
        'runuser() { echo "INTEGRITY_CHECK"; }',
        'cmp_tables() { echo "COUNTS_CHECK"; }',
        'OLD_USER=synthetic OLD_DIR=/unused OLD_DATA=/unused BK="$FIXTURE" VOLATILE="" IGNORED=""',
      ].join("\n");
      const harness8 = [
        "set -uo pipefail", common, "FAILS=0",
        'want() { if [ "$2" != "$3" ]; then FAILS=$((FAILS+1)); fi; }',
        'chk() { shift; if ! "$@"; then FAILS=$((FAILS+1)); fi; }',
        executableSnippet(step8), 'echo "LOCAL_INTEGRITY_REACHED"', '[ "$FAILS" -eq 0 ]',
      ].join("\n");
      const harness9 = ["set -euo pipefail", common, executableSnippet(step9)].join("\n");
      const env = { ...process.env, PATH: cwd + ":" + process.env.PATH, SCENARIO: scenario, FIXTURE: cwd, RUNBOOK_TEST_NODE: process.execPath };
      for (const [idx, harness] of [harness8, harness9].entries()) {
        writeFileSync(join(cwd, "requests"), "");
        const run = spawnSync("bash", ["-c", harness], { env, encoding: "utf8", timeout: 5000 });
        assert.ifError(run.error);
        assert.equal(run.signal, null);
        const output = run.stdout + run.stderr;
        const expected = scenario === "valid" ? 0 : 1;
        assert.equal(run.status, expected, output);
        assert.doesNotMatch(output, /No such file or directory|command not found/);
        const requests = readFileSync(join(cwd, "requests"), "utf8").trim().split("\n").filter(Boolean);
        const expectedRequests = ["valid", "curl-failure"].includes(scenario)
          ? ["https://lumi.example.ts.net:8443/api/store", ...(idx === 0 ? ["https://lumi.example.ts.net:8443/api/auth/status", "https://lumi.example.ts.net:8443/"] : [])]
          : [];
        assert.deepEqual(requests, expectedRequests);
        if (idx === 0) assert.match(output, /LOCAL_INTEGRITY_REACHED/);
        else {
          assert.match(output, /INTEGRITY_CHECK/);
          assert.match(output, /COUNTS_CHECK/);
        }
        if (["malformed", "nonzero", "timeout"].includes(scenario)) {
          assert.match(output, /SELHANI/);
          assert.doesNotMatch(output, /lumi\.example\.ts\.net/);
        }
      }
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
}
