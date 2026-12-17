// Owner decision 2026-12-17: draft PRs run only the fast `PR Checks`; every other PR-triggered
// workflow (browser suites, focused regressions and the Playwright config-impact dispatcher) starts
// once the PR is marked ready for review and on every push after that. Only `pr-checks.yml` is exempt.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";

const directory = ".github/workflows";
const exempt = new Set(["pr-checks.yml"]);
const dispatcherName = "playwright-config-impact-browser.yml";
const gate = "github.event_name != 'pull_request' || !github.event.pull_request.draft";

function prBlock(yaml) {
  const lines = yaml.split(/\r?\n/);
  const start = lines.findIndex(line => /^  pull_request:\s*$/.test(line));
  if (start < 0) return null;
  const block = [];
  for (const line of lines.slice(start + 1)) {
    if (/^  \S/.test(line) || /^\S/.test(line)) break;
    block.push(line);
  }
  return block.join("\n");
}

function jobs(yaml) {
  const out = new Map();
  let inside = false, name = null;
  for (const line of yaml.split(/\r?\n/)) {
    if (!inside) { if (line === "jobs:") inside = true; continue; }
    const match = line.match(/^  ([A-Za-z0-9_-]+):\s*$/);
    if (match) { name = match[1]; out.set(name, ""); }
    else if (/^\S/.test(line)) name = null;
    else if (name) out.set(name, out.get(name) + line + "\n");
  }
  return out;
}

// The complete inventory of PR-triggered workflows, not only browser ones.
const browserWorkflows = readdirSync(directory).filter(name => name.endsWith(".yml") && !exempt.has(name))
  .map(name => ({ name, yaml: readFileSync(path.join(directory, name), "utf8") }))
  .filter(({ yaml }) => prBlock(yaml) !== null);

test("every PR-triggered workflow except PR Checks also runs when a draft becomes ready for review", () => {
  assert.ok(browserWorkflows.length >= 25, "found " + browserWorkflows.length);
  for (const required of [dispatcherName, "r2d-project-reads.yml", "c3b-focused-unit.yml", "r3-personal-acceptance-browser.yml"])
    assert.ok(browserWorkflows.some(w => w.name === required), "inventory lacks " + required);
  for (const { name, yaml } of browserWorkflows)
    assert.match(prBlock(yaml), /^    types: \[opened, synchronize, reopened, ready_for_review\]$/m, name);
});

test("every job of those workflows skips draft PRs (PR Checks still run on drafts)", () => {
  for (const { name, yaml } of browserWorkflows) {
    for (const [job, body] of jobs(yaml)) {
      // Dispatcher jobs other than `scope` all need `scope`: a skipped scope skips them, and the
      // ready_for_review run re-classifies the same SHA (config-only change, no new push needed).
      if (name === dispatcherName && job !== "scope") {
        assert.match(body, /^    needs:\s*scope\s*$/m, `${name} › ${job} must depend on the gated scope job`);
        continue;
      }
      const condition = body.match(/^    if:\s*(.+)$/m)?.[1] ?? "";
      const dispatchOnly = /^github\.event_name == 'workflow_dispatch'$/.test(condition.trim());
      assert.ok(dispatchOnly || condition.includes(gate), `${name} › ${job} lacks the draft gate`);
    }
  }
});

test("PR Checks keep running on every PR push, drafts included", () => {
  const yaml = readFileSync(path.join(directory, "pr-checks.yml"), "utf8");
  assert.doesNotMatch(yaml, /pull_request\.draft/);
});
