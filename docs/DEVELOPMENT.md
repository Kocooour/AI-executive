# Development workflow

This guide defines the local conventions for developing and testing Lumi in parallel. It supplements [AGENTS.md](../AGENTS.md); the canonical product requirements are in [PRODUCT.md](PRODUCT.md), UX/UI requirements in [UX-UI.md](UX-UI.md), and technical contracts in [ARCHITECTURE.md](ARCHITECTURE.md); [README.md](../README.md) is the index.

## Working conventions

- Keep `main` deployable. Every change starts in its own branch and is delivered through a pull request.
- Give every active implementation stream its own Git worktree or full checkout. Do not share a working tree between agents.
- Give every running development instance a distinct port and distinct mutable state.
- Never commit `.env.local`, database files, local storage directories, or credentials.
- Record the branch, port, local-state prefix, validation, and preview URL (when available) in the pull request.

Suggested names:

| Purpose | Branch | Worktree directory | Port | State prefix |
| --- | --- | --- | --- | --- |
| Stable baseline | `main` | `../lumi-main` | 3000 | `lumi_main` |
| Codex change | `codex/<ticket>-<topic>` | `../lumi-codex-<topic>` | 3001 | `lumi_codex_<topic>` |
| Claude change | `claude/<ticket>-<topic>` | `../lumi-claude-<topic>` | 3002 | `lumi_claude_<topic>` |
| PR preview/local check | `pr/<number>` | `../lumi-pr-<number>` | 30xx | `lumi_pr_<number>` |
| Integration test | `integration/<ticket>-<ticket>` | `../lumi-integration-<topic>` | 3010 | `lumi_integration_<topic>` |
| A/B option | `experiment/<topic>-a` or `-b` | `../lumi-<topic>-a` or `-b` | adjacent free ports | matching variant suffix |

Choose a meaningful, filesystem-safe `<topic>`. Do not reuse a port or state prefix while its instance is still running.

## Outcome-based milestones and PR checkpoints

The binding rules (1–3 PR budget, max. two consecutive synthetic PRs, owner decision when over budget, no roadmap-only PRs) are in [AGENTS.md](../AGENTS.md#outcome-based-milestone-governance-binding). Group a milestone's PRs with a GitHub Milestone or label; start every PR description with:

```text
Milestone: <link>
Acceptance step / synthetic: <what end-to-end criterion advances> / yes|no
```

## Create isolated worktrees

Start from a clean, up-to-date clone:

```bash
git fetch origin
git worktree add ../lumi-codex-recurrence -b codex/42-recurrence origin/main
git worktree add ../lumi-claude-command-palette -b claude/51-command-palette origin/main
```

Install dependencies inside each worktree so its setup is explicit:

```bash
cd ../lumi-codex-recurrence
pnpm install --frozen-lockfile
```

List active worktrees before removing one:

```bash
git worktree list
git worktree remove ../lumi-codex-recurrence
git branch -d codex/42-recurrence
```

Only remove a worktree after its changes are merged or deliberately preserved elsewhere. Never delete a worktree containing uncommitted work.

## Isolate environment and local state

Copy the project’s environment template when one is available, or create an ignored `.env.local` per worktree. Use the same application settings needed by the feature, but change every writable resource.

Example shape (adapt variable names to the current application configuration; do not invent unsupported production variables):

```dotenv
# ../lumi-codex-recurrence/.env.local
PORT=3001
DATABASE_URL=file:./.local/lumi_codex_recurrence.db
LUMI_STORAGE_DIR=./.local/storage
LUMI_CACHE_DIR=./.local/cache
```

For this repository, SQLite is the canonical server-side store and browser IndexedDB is a local cache. Treat both as instance-specific during development. If the active configuration uses a different database, container, object store, upload directory, or service name, give it the same branch-specific suffix. Do not run migrations, cleanup jobs, seed scripts, or destructive tests against another branch’s state or production data.

Use synthetic test accounts and data for previews and local testing. Keep secrets in the local environment or the deployment provider’s secret store, never in a branch.

## Run parallel local instances

The development server accepts a port argument after `--`:

```bash
# main worktree
pnpm dev --port 3000

# Codex worktree
pnpm dev --port 3001

# Claude worktree
pnpm dev --port 3002
```

Open the corresponding local addresses, such as `http://localhost:3001`. Stop each process before reusing its port.

`pnpm dev` skips sign-in only when `AI_EXECUTIVE_AUTH_ENABLED=false` is set in the instance's ignored `.env.local`. A production build (`pnpm build && pnpm start --port 3002`) always enforces sign-in, so it needs a throwaway local `AI_EXECUTIVE_PASSWORD_HASH` (`pnpm --silent hash-password`, password on stdin) and `AI_EXECUTIVE_SESSION_SECRET`. In both cases point `AI_EXECUTIVE_DATA_DIR` at an instance-specific directory.

During PR development run focused checks in the affected worktree; the `PR Checks` action chooses relevant unit-test files based on the PR diff. Use these commands locally as appropriate (the unfiltered `pnpm test` is used on `main` and at release, or for high-risk/toolchain PRs):

```bash
pnpm typecheck
node --experimental-loader ./tests/ts-loader.mjs --test tests/context-search.test.mjs  # example focused test
pnpm build
```

`pnpm test` covers deterministic `lib/` behavior only; it does not exercise the UI. Passing it is not evidence that a UI change was tested.

`pnpm test:e2e` builds this checkout, starts it on port 3100 with a temporary data directory and throwaway credentials, signs in once, seeds synthetic data and runs the scenarios in `e2e/` one after another against that instance: the Home brief, capture, the view in the address, a task link, the confirmation dialog, Settings sections, a lost connection and signing out. Its sign-in settings and data directory always come from the test run, never from an existing instance. Next.js still loads the checkout's ignored `.env.local`; the test instance therefore blanks the model provider key and the extra origins and sets the integration token to a random value of the run (the data-boundary scenarios present it to endpoints that must refuse it), and writes security alerts into its own temporary directory. A new variable that reaches an outside service must be added to that list in `playwright.config.ts`.

- The build goes into the checkout's `.next`, like `pnpm build`. Do not run the suite in a checkout that is serving an instance from `.next` at the same time (a `pnpm start` instance or the production checkout); use a separate worktree.
- First use on a machine: `pnpm install`, then `pnpm exec playwright install chromium` (`E2E_CHROMIUM=/path/to/chromium` uses an existing browser instead).
- One scenario: `pnpm test:e2e -g "part of its name"`. A failure prints the path of a trace; open it with `pnpm exec playwright show-trace <path>`. Traces of failed scenarios are kept in the checkout's ignored `test-results/`. The instance's data, session and credentials live in a private directory in the system temp directory that is removed when the run ends.
- `E2E_PORT=3105` picks another port when 3100 is taken by a parallel instance; `E2E_SKIP_BUILD=1` reuses the existing `.next` build of the same checkout; it does not notice source changes made since that build, so use it only right after a build.
- The scenarios share one instance and one session because sign-in is rate limited; add a scenario before the two sign-out scenarios, which must stay last.
- The suite covers the main paths only. It does not replace checking a UI change on the branch instance, and it does not cover a real calendar feed or a real iCloud account, passkeys, push delivery, drag and drop or an installed app. The iCloud calendar scenarios run against a local mock CalDAV server (`e2e/caldav-mock.ts`) on a random loopback port; the test instance gets `AI_EXECUTIVE_E2E=true` and `AI_EXECUTIVE_E2E_CALDAV_URL`, which only together, and only for a loopback `http://` address, make the server use it instead of iCloud.
- `e2e/` and `playwright.config.ts` are excluded from the app's `tsconfig.json`, so a production build does not need the test dependency. `pnpm typecheck` does need it.

Add and run focused automated checks when a feature introduces them. For UI-sensitive work, test desktop and narrow/mobile layouts on the branch instance; for persistence work, include a restart, migration/rollback (when relevant), and data-isolation check.

## CI policy: fast PR checks, main regression, release gate

The [PR Checks workflow](../.github/workflows/pr-checks.yml) covers pull requests and `main` under a single workflow. On PRs (#493) it runs `PR static checks` (whitespace, typecheck, privileged ownership regression, build, router smoke) in parallel with five disjoint `PR unit tests (shard N/5)` jobs; the stable `PR Checks` job succeeds only when the static job and every shard succeeded:

- **Pull requests — `PR Checks` (required merge status).** On each PR update, validate changed-line whitespace. For code/configuration changes, install locked dependencies, check the deployment shell script, run `pnpm typecheck`, focused unit tests selected by [`scripts/ci-pr-tests.mjs`](../scripts/ci-pr-tests.mjs), and `pnpm build`. Documentation-only PRs do not spend time on dependency installation, typecheck or build, but still yield the same required status. Changes in `tests/*.test.mjs` include those test files; changes to API routes, UI and other application modules include tests reached through the repository's reverse import graph (direct and transitive static/dynamic-literal imports), plus tests referencing changed files via strings. API route changes without a discoverable HTTP test conservatively run the complete unit suite. File-reading regressions have explicit path mappings: changes to design-system assets (JSON/CSS/component previews) run `design-tokens.test.mjs`, changes to the full-browser workflow run `browser-e2e-workflow.test.mjs`, and deployment-script changes run `deploy-safe.test.mjs`. Other workflow edits run every test that reads workflow definitions (plus basic smoke); if no such test is found, the full suite. Changes to `pr-checks.yml`, CI selectors, test fixtures/support, lockfile and test loader run the full unit suite. The selection is split into shards by file size with the slow deployment suite isolated; every selected file runs exactly once, and `deploy-safe` is not repeated after its early gate. Markdown-only documentation PRs can skip code checks, but other files under `docs/` (such as design assets) cannot. Every PR runs basic smoke units. Security/ACL/identity-related paths additionally trigger relevant authorization, visibility and evidence-leakage tests. Toolchain, lockfile and test loader changes run the full unit suite even on PRs. CI selection is not a substitute for reviewing the dependency graph or adding a newly needed test.
- **Merges to `main` — `Main Regression` (post-merge release blocker).** On every push to `main` (and manual dispatch), run deployment script validation, `pnpm typecheck`, the complete `pnpm test` suite, `pnpm build`, and the Next-router HTTP smoke. Do not require this post-merge job as a PR status check. Failures must be investigated and fixed through a normal PR; no production release while the intended `main` commit has a failing or missing regression result.
- **Before production — `Browser E2E` (exact-SHA manual release gate).** Run the complete browser suite only on the exact SHA being deployed, in addition to unit/build validation. A matching green E2E run is mandatory; it is not a merge prerequisite. Out-of-cycle full E2E requires explicit prior approval from the project owner. Targeted Playwright scenarios and path-scoped focused browser CI (such as IndexedDB) remain allowed for PR validation.

**Draft PRs** run only `PR Checks`. Every other PR-triggered workflow (focused, scoped and acceptance browser suites, the R2d project read and C-3b focused unit regressions, and the Playwright config-impact dispatcher, whose `scope` job gates all its calls) adds `ready_for_review` to its event types and skips its jobs while the PR is a draft, so marking a PR ready starts them, also for a config-only change without a new push, and every later push repeats them (owner decision 2026-12-17; guarded by `tests/pr-draft-browser-gate.test.mjs`). Mark a PR ready before relying on browser coverage.

The `PR Checks` concurrency group cancels superseded CI runs when the same PR receives a new push; it does not cancel the separate `main` regression. The existing change-scoped [R2d project read regressions](../.github/workflows/r2d-project-reads.yml) and [Focused IndexedDB browser](../.github/workflows/target-sync-indexeddb.yml) continue to run on non-draft PRs when their relevant paths change, and must be respected if they fail. The workflow intentionally does not introduce an ESLint invocation: this repository currently has no configured `lint` script or ESLint dependency. Patch whitespace, TypeScript and build checks remain enforced; adding ESLint is a separate toolchain change.

If GitHub branch protection is unavailable or not enforced, manually verify (1) current PR head and `main` SHAs; (2) successful `PR Checks` for the latest integrated PR; (3) relevant focused security/integration/browser checks; (4) an immediate documented code review on the exact head SHA, with no actionable findings and all previous review threads resolved; and (5) a compare-and-swap head guard before merge. Configure rulesets, when available, to require only the stable `PR Checks` status on PRs, not `Main Regression` or `Browser E2E`. Existing protection requirements remain binding until they are explicitly changed by an authorized administrator. Never bypass a failing check or weaken an assertion to expedite a merge.

## Full browser E2E: mandatory production-release gate

Outside the mandatory pre-deployment release gate, a full browser E2E run requires **explicit prior approval from the project owner**. Otherwise use focused browser scenarios (for example `pnpm test:e2e -g "part of its name"`) and the lightweight PR checks. This restriction applies equally to local runs, agents/subagents, and manually dispatched GitHub workflows. **There is no transition-PR exception or implicit checkout of the workflow-dispatch branch tip.** Every full-workflow dispatch requires an explicit `target_sha`. For an exceptional non-`main` run, the repository owner must personally dispatch the run on that branch and supply a link to their **prior** approval in `approval_reference`. The workflow checks that the actor is the repository owner and the SHA is reachable from the dispatch branch; it records the reference for audit but **cannot independently prove that the link contains a real approval**. The owner must verify this manually. Local full-suite runs likewise depend on owner approval and are not technically gated.

The [Browser E2E workflow](../.github/workflows/browser-e2e.yml) runs via **manual `workflow_dispatch` only**, with the exact 40-character `target_sha` required for **all** invocations. It is **mandatory immediately before deploying a release to the server**, not before each PR merge. Once all intended changes are merged into `main`, identify the exact 40-character SHA of `origin/main` that will be deployed. Dispatch the workflow on `main` with this explicit input: `gh workflow run browser-e2e.yml --ref main -f target_sha=<40-character-SHA>`. The job checks out **the input SHA**, verifies the actual checked-out `HEAD`, and records that SHA in the job summary and the workflow run name. Inspect the completed run, its `target_sha` label and successful `Verify exact E2E target SHA` step; verify the recorded checkout SHA is **identical** to the deployment target. Do not infer the tested SHA solely from GitHub Actions `head_sha`: that field identifies the dispatch ref, which may have advanced before or during the run. The pre-deployment check must complete successfully for all steps: locked dependency install, deployment-script syntax, `pnpm typecheck`, `pnpm test`, `pnpm build`, Chromium installation, and the entire `pnpm test:e2e` suite.

The workflow uses Node.js 22, pnpm 10, and the locked Playwright Chromium version. The CI E2E server binds to `127.0.0.1:3100` with temporary SQLite data, throwaway credentials, and loopback mock CalDAV; no production secrets or database are used. The production build is reused with `E2E_SKIP_BUILD=1` only after a successful build in the same job. Tests remain sequential because they share one seeded instance; do not enable parallel workers without redesigning fixtures. On failure, use the workflow logs and the `lumi-playwright-*` trace artifact (retained seven days).

**E-2/F-1 targeted push browser acceptance:** use two separate Playwright invocations, each with a fresh isolated harness (the same environment/profile as the corresponding steps in `.github/workflows/r3-personal-acceptance-browser.yml`, including `LUMI_TARGET_PUSH_E2E=true`):

```sh
pnpm exec playwright test e2e/target-push-delivery.spec.ts --grep-invert 'F-1:' --project=desktop --output=test-results/e2-push
pnpm exec playwright test e2e/target-push-delivery.spec.ts --grep 'F-1:' --project=desktop --output=test-results/f1-planning
```

**#529 quick completion and When popover targeted browser acceptance:** one Playwright invocation in the personal acceptance environment (`LUMI_TARGET_PERSONAL_ACCEPTANCE_E2E=true`, personal-v1 profile, `E2E_SKIP_BUILD=1` after one `pnpm build` with `NEXT_PUBLIC_LUMI_DESIGN_V1_PREVIEW=1`; the step in `.github/workflows/r3-personal-acceptance-browser.yml` is the reference). It covers D1 to D5 at 390 and 1280 px (including the touch-device swipe) and pixel contrast plus screenshots of the popover and the project circle in Night and Light. It seeds its own rows directly in the isolated store and never touches production state:

```sh
pnpm exec playwright test e2e/target-personal-defer-complete.spec.ts --project=desktop --output=test-results/defer-complete
```

Do not run the entire file in a single invocation: F-1 and E-2 advance the shared fixed server clock across multiple days, together exceeding the seven-day owner-session lifetime. The split preserves both the real session boundary and full coverage without extending authentication or weakening assertions.

**Production deployment entrypoint:** After confirming the successful exact-SHA release E2E gate, use [deployment/DEPLOY.md](../deployment/DEPLOY.md) to run the **reviewed target commit's** `deployment/deploy-safe.sh` through the pinned-SHA launcher. Do not invoke the existing on-disk `/opt/ai-executive/deployment/deploy-safe.sh`: its older contents may omit a first-rollout initialization (including the owner-session revocation cutoff), even though it later fast-forwards the checkout.

An absent, pending, failed, cancelled, or incomplete `Browser E2E` run **blocks server deployment but does not block merging PRs**. If `main` advances after the release test, `deploy-safe.sh` requires the new tip of `origin/main`, so rerun the complete release gate on the new exact SHA before deploying. If an older commit must be tested independently, dispatch from `main` with its explicit `target_sha`; the workflow verifies it is reachable from `main`. Note that `deploy-safe.sh` itself does **not** deploy arbitrary older commits: its `TARGET` must equal the current fetched `origin/main`, and its update must be fast-forward. Rolling back is a separate controlled procedure. A successful browser run from an individual PR or an earlier `main` commit does not qualify a different release SHA. If the release suite fails, fix the issue in a new PR, merge it through the normal PR gate, and repeat the release E2E check. The pre-deployment E2E gate is currently **enforced by the operator, not by `deploy-safe.sh`**: the production host is not assumed to have an authenticated GitHub CLI/token, and the script does not query workflow results. Before executing it, the operator must confirm the matching successful E2E run and record its URL and target SHA in the release/deployment notes. No deployment is permitted if that check is missing, pending, or failing. Keep deployment backup, rollback, service, database-integrity and HTTPS/auth-boundary checks unchanged. GitHub Actions validates an isolated candidate; it does **not** deploy Lumi or inspect the production database.

Targeted `pnpm test:e2e -g "part of its name"` scenarios remain available locally in an isolated checkout for debugging and acceptance tests. Running the **entire** suite locally outside the pre-deployment gate requires explicit prior approval from the project owner. Never run either kind of test against production state or use real credentials or production paths.

## Review and integration workflow

1. An implementation author develops and validates the change in its own branch/worktree.
2. Open a pull request with the local reproduction details and, if supported, a dedicated preview deployment. **Immediately perform a complete PR diff review** on that head and record the result in a traceable GitHub review or report. The primary model or author may be the reviewer; an independent reviewer is encouraged on complex or security-sensitive work, but **not required**.
3. If Codex and Claude have related concurrent changes, request reciprocal cross-review of their implementations and validate the interaction boundaries. The two separate functional and regression test-agent roles from [AGENTS.md](../AGENTS.md#required-model-roles) remain in place.
4. On each review finding, fix it in the same PR or explain and resolve it (create a follow-up issue for out-of-scope work; obtain owner decisions for product changes or security dismissals). **Every push changing the diff immediately triggers another whole-diff review.** Continue until the **latest review on the exact head has no actionable findings** and **every earlier review thread is resolved**. Do not call the PR complete, ready, or mergeable merely because a review was requested or CI passed. Record the head/base SHAs, reviewer, report link and dispositions for each round. If `main` changes, re-review interactions with the new base. The binding rules are in [AGENTS.md](../AGENTS.md#mandatory-code-review-on-every-pr).
5. When two or more changes interact, create an integration branch from the current target branch:

   ```bash
   git fetch origin
   git switch -c integration/42-51 origin/main
   git merge --no-ff origin/codex/42-recurrence
   git merge --no-ff origin/claude/51-command-palette
   pnpm install --frozen-lockfile
   pnpm build
   pnpm start --port 3010
   ```

   Resolve integration conflicts and test the combined behavior, including the boundary between the features. Push the integration branch only when it is useful for shared review or CI; it is normally temporary.

6. Merge individual PRs only after their **clean current-head review**, all earlier comments/threads resolved, successful **PR Checks**, and relevant combined validation. If the repository enforces separate GitHub reviewer approvals, obey that protection until the owner changes it. The full Browser E2E suite is required later, before a server deployment, on the exact intended release commit. Delete temporary integration branches and worktrees only after the work is safely merged.

If infrastructure provides preview deployments, configure one isolated preview per PR. Use preview-specific environment values and test data, and put its URL plus any setup steps in the PR. A preview must not share a writable production database, storage bucket/prefix, scheduled-job identity, or notification credentials.

## Implementation through ChatGPT

Owner decisions 2026-12-17 and 2026-12-21 ([AGENTS.md](../AGENTS.md#implementation-through-chatgpt-owner-decisions-2026-12-17-and-2026-12-21)): the owner may give an implementation brief to ChatGPT. Chat mode and Codex share one usage limit, so the workflow is the same for both; without a local environment the implementer works only through the GitHub API and does not watch CI by itself.

1. **Brief.** The coordinator (Claude) writes the brief with milestone, scope, base SHA, branch `codex/<topic>`, the "work through the GitHub API" section and the **recommended minimal model** with a one-line reason (lightweight `gpt-6-luna` for small fixes, medium `gpt-6-sol` for ordinary features, a strong model for security-sensitive work or root-causing intermittent failures).
2. **Implementer.** ChatGPT creates the branch from the base SHA through the API, commits in logical steps, opens a **draft** PR right away (description starting with `Milestone:` and `Acceptance step / synthetic:`), and pushes.
3. **CI rounds.** Draft PRs run only `PR Checks` (typecheck, selected unit tests, build); every other PR-triggered workflow (browser suites, focused security/ACL regressions, the config-impact dispatcher) skips drafts and starts on `ready_for_review` and on every later push (`tests/pr-draft-browser-gate.test.mjs` guards this). The owner pastes the standard message below after each CI round; the implementer reads Actions results and logs, fixes, pushes, and marks the PR **ready for review** only when CI is green and no finding is open.
4. **Coordinator.** When the implementer reports a round as done, Claude first confirms on GitHub that a new commit or PR comment exists (a chat reply alone is not a push). Claude watches the ready PR, performs the whole-diff review, runs the two independent testers and targeted browser checks, fixes small findings itself and returns larger ones as one consolidated PR review (the owner relays one standard message). Merge only on the owner's instruction; the release gates before deployment are unchanged.

Standard message for each CI or review round:

```text
Pokračuj na svém otevřeném PR (Kocooour/AI-executive):
1. Přes GitHub API načti stav posledního head: PR Checks a ostatní check-runs. Pokud něco běží, napiš jen „CI ještě běží“ a skonči.
2. Pokud je něco červené: přečti log neúspěšného jobu, najdi příčinu, oprav ji commitem a pushni. Testy neoslabuj, kontroly nevypínej. Do PR napiš jednu větu, co jsi opravil.
3. Pokud jsou v PR nové komentáře nebo review s nálezy: oprav je, pushni a na každý komentář odpověz, čím je vyřešený.
4. Pokud je všechno zelené a žádný nález nezbývá: přepni PR na „ready for review“ a napiš „PR #N je připravený pro koordinátora“.
Odpověz stručně: stav CI, co jsi udělal, SHA posledního commitu.
```

The implementer never weakens tests, disables checks or edits workflows to get green, and never runs the full `Browser E2E` release gate.

## A/B feature experiments

When the team is comparing two valid designs, create two separate branches/worktrees instead of mixing alternatives in one branch:

```bash
git worktree add ../lumi-command-palette-a -b experiment/command-palette-a origin/main
git worktree add ../lumi-command-palette-b -b experiment/command-palette-b origin/main
```

Run each variant with a separate port and state prefix, document the hypothesis and evaluation criteria, and compare the two instances or previews. Select one variant explicitly. Do not merge both alternatives unless their scopes are later made complementary.

## Pull request checklist

- [ ] `Milestone:` and `Acceptance step / synthetic:` lines present; PR assigned to the milestone
- [ ] Dedicated branch and isolated worktree/check-out used
- [ ] Unique port and local database/storage/environment prefix used
- [ ] Production build and relevant focused checks pass
- [ ] UI and persistence behavior tested where affected
- [ ] Cross-review completed where related parallel streams require it; otherwise independent review is optional
- [ ] Whole-diff review performed immediately after opening the PR and each diff-changing push; latest exact-head review has **zero new actionable findings** and all prior comments/threads are resolved, with round records (head/base SHA, reviewer, report link) and integration re-review if `main` moved
- [ ] Integration branch tested for interacting parallel changes, or not needed with a stated reason
- [ ] Preview deployment checked when available
- [ ] No credentials, local state, or generated mutable data committed
