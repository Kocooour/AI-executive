#!/usr/bin/env bash
# #549: one isolated real SQLite store per viewport/theme/provider case.
# Identity/Area deletion is intentionally forbidden in the target schema.
# Playwright globalTeardown removes its run directory in finally; this outer
# EXIT trap also discards the case's entire private temp root if setup, a test,
# or teardown fails. Browser traces and screenshots stay outside that root.
set -euo pipefail

mode="${1:?local or nonlocal}"
output="${2:?artifact output directory}"
log="${3:?browser log path}"
case "$mode" in local|nonlocal) ;; *) echo "Invalid #549 mode" >&2; exit 2;; esac

failed=0
for width in 390 1280; do
  for theme in night light; do
    echo "#549 isolated case: $mode $width $theme" | tee -a "$log"
    if (
      case_dir="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/lumi-assistant-549.XXXXXXXX")" || exit 1
      trap 'status=$?; rm -rf -- "$case_dir" || exit 1; exit "$status"' EXIT
      # Don't accept a parent process's run/store: config provisions new
      # credentials, new owner, new target-store and new model port per case.
      env -u LUMI_E2E_RUN_DIR -u LUMI_E2E_TARGET_STORE \
        TMPDIR="$case_dir" LUMI_TARGET_PERSONAL_ACCEPTANCE_E2E=true \
        LUMI_TARGET_ASSISTANT_E2E="$mode" \
        pnpm exec playwright test e2e/target-personal-assistant.spec.ts \
          --project=desktop --grep "#549 $mode $width $theme$" \
          --output="$output/$width-$theme" 2>&1 | tee -a "$log"
    ); then
      echo "#549 PASS: $mode $width $theme (isolated case cleaned)" | tee -a "$log"
    else
      echo "#549 FAIL: $mode $width $theme" | tee -a "$log"
      failed=1
    fi
  done
done
exit "$failed"
