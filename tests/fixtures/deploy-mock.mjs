#!/usr/bin/env node
// Test-only command shims. NEVER installed on a production server.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";

const root = process.env.LUMI_TEST_ROOT;
if (!root || !root.includes("lumi-deploy-test-")) process.exit(92);
const name = process.env.LUMI_TEST_COMMAND || path.basename(process.argv[1]);
const args = process.argv.slice(2);
const app = path.join(root, "opt/ai-executive");
const dbFile = path.join(root, "var/lib/ai-executive/store.sqlite");
const state = path.join(root, "state");
const scenario = process.env.LUMI_TEST_SCENARIO;
const before = "a".repeat(40);
// Deploy follow-up tests can advance from the first reviewed commit B to
// distinct commit C. PREV==TARGET is deliberately forbidden in production.
const target = scenario.startsWith("targetc3b") &&
  fs.existsSync(path.join(state,"next-target")) ? "c".repeat(40) : "b".repeat(40);
const stateFile = (f) => path.join(state, f);
const get = (f) => fs.readFileSync(stateFile(f), "utf8").trim();
const set = (f,v) => fs.writeFileSync(stateFile(f), String(v));
const log = (value) => fs.appendFileSync(stateFile("events"), value + "\n");
function run(real, actualArgs) {
  const child = spawnSync(real, actualArgs, { stdio: "inherit", env: process.env });
  process.exit(child.status ?? 98);
}
switch (name) {
  case "tailscale": {
    // Synthetic tailnet identity; the production script derives its HTTPS origin from it.
    if (args.join(" ") !== "status --json") process.exit(2);
    if (scenario === "tailscaleunavailable") process.exit(1);
    const dnsName = scenario === "tailscaleinvalid" ? "evil.example.com." : "lumi-test.example.ts.net.";
    process.stdout.write(JSON.stringify({ Self: { DNSName: dnsName } }));
    break;
  }
  case "id":
    if (args[0] === "-u") { console.log("0"); break; }
    process.exit(8);
  case "stat":
    if (args[0] === "-c" && args[1] === "%u") { console.log("0"); break; }
    if (args[0] === "-c" && args[1] === "%d:%i") {
      const st=fs.statSync(args[args.length-1]);
      console.log(st.dev+":"+st.ino); break;
    }
    if (args[0] === "-c" && args[1] === "%a") {
      console.log((fs.statSync(args[args.length - 1]).mode & 0o777).toString(8));
      break;
    }
    process.exit(8);
  case "du":
    console.log("5120\t" + args[args.length - 1]); break;
  case "df":
    console.log("Filesystem 1024-blocks Used Available Capacity Mounted on");
    console.log("synthetic 20000000 1000 " + (scenario === "lowspace" ? "1024" : "12000000") + " 1% /");
    break;
  case "getent":
    if (args[0] === "group" && args[1] === "ai-executive") { console.log("ai-executive:x:999:"); break; }
    process.exit(8);
  case "chgrp":
    // No root privileges in CI. runuser's permission test inspects the actual group mode bits.
    break;
  case "sleep":
    // Avoid the 60-second readiness timeout in fault-injection tests.
    break;
  case "systemctl": {
    const verb = args[0];
    if (verb === "show-environment") {
      // The system manager's inherited target flags can override an off
      // EnvironmentFile unless the loaded global environment is checked.
      if (scenario === "offmanagerenvlarge") {
        // Early forbidden flag + a large tail used to make grep -q close
        // before printf finishes; under pipefail that could be misread as OK.
        process.stdout.write("AI_EXECUTIVE_TARGET_STAGING_HTTP_ENABLED=true\n" +
          "LONG_BENIGN_ENV=" + "x".repeat(256 * 1024) + "\n");
      } else if (scenario === "offmanagerenvlargesafe") {
        process.stdout.write("LANG=C.UTF-8\n" +
          "LONG_BENIGN_ENV=" + "x".repeat(256 * 1024) + "\n");
      } else {
        console.log(scenario === "targetmanagerenv" ?
          "AI_EXECUTIVE_TARGET_STAGING_HTTP_ENABLED=true" : "LANG=C.UTF-8");
      }
      break;
    }
    if (verb === "is-active") {
      const active = get("service") === "active";
      if (!args.includes("--quiet")) console.log(active ? "active" : "inactive");
      process.exit(active ? 0 : 3);
    }
    if (verb === "show") {
      const prop = args[args.indexOf("-p") + 1];
      if (scenario === "offexecxunsupported" && prop === "ExecStartEx") process.exit(8);
      const envfile = path.join(root, "etc/ai-executive/ai-executive.env");
      const extraFile = path.join(root, "etc/ai-executive/override.env");
      const defaults = [
        "NODE_ENV=production", "PORT=3000", "NEXT_TELEMETRY_DISABLED=1",
        "AI_EXECUTIVE_DATA_DIR=" + path.join(root, "var/lib/ai-executive"),
      ].join(" ");
      const execChanged = ["offexechanged", "targetexechanged"].includes(scenario) ||
        (["offexecdriftbuild", "targetexecdriftbuild", "targetexecdriftpoststart"].includes(scenario) &&
          fs.existsSync(stateFile("exec-changed")));
      // The disposable deploy test substitutes the production /usr/bin/node
      // with the runner Node binary; mirror the same explicit unit contract.
      const expectedExec = "{ path=" + process.execPath + " ; argv[]=" + process.execPath + " " +
        path.join(app, "node_modules/next/dist/bin/next") +
        " start --hostname 127.0.0.1 ; ignore_errors=no ; " +
        "start_time=[n/a] ; stop_time=[n/a] ; pid=0 ; code=(null) ; status=0/0 }";
      // Legacy ExecStart deliberately hides the prefix flags. Mock the
      // distinct ExecStartEx format so a +/!/!! command with identical argv
      // passes the legacy check but fails the actual privilege guard.
      const privilegedPrefix = ["offexecflagsplus", "targetexecflagsplus"].includes(scenario) ||
        (["offexecflagsdriftbuild", "targetexecflagsdriftbuild", "targetexecflagsdriftpoststart"].includes(scenario) &&
          fs.existsSync(stateFile("exec-flags-changed")));
      const ignoredIdentity = ["offexecflagsbang", "targetexecflagsbang"].includes(scenario);
      const unrelatedPrefix = scenario === "offexecflagsignore";
      const flags = privilegedPrefix ? "fully-privileged" :
        ignoredIdentity ? "no-setuid" : unrelatedPrefix ? "ignore-failure" : "";
      const expectedExecEx = expectedExec.replace("ignore_errors=no", "flags=" + flags);
      const lateIdentity = ["offuserdriftbuild", "targetuserdriftbuild"].includes(scenario) &&
        fs.existsSync(stateFile("identity-changed"));
      const lateProtection = ["offhardeningdriftbuild", "targethardeningdriftpoststart"].includes(scenario) &&
        fs.existsSync(stateFile("hardening-changed"));
      const lateMount = ["offtmpfsdriftbuild", "targettmpfsdriftpoststart"].includes(scenario) &&
        fs.existsSync(stateFile("mount-changed"));
      const lateImage = scenario === "targetmountdriftbuild" &&
        fs.existsSync(stateFile("mount-changed"));
      const targetStore = path.join(root, "var/lib/ai-executive-target/personal-v1");
      // Only this exact production drop-in path is approved. Invalid variants
      // model systemctl's loaded value, not a file created by the test.
      const securityOutbox = "/var/lib/ai-executive-security/outbox";
      const readWritePaths = {
        offsecurityoutbox: securityOutbox,
        targetsecurityoutbox: securityOutbox,
        offsecurityparent: "/var/lib/ai-executive-security",
        targetsecurityparent: "/var/lib/ai-executive-security",
        targetsecuritybroad: "/var/lib",
        targetsecuritytrailing: securityOutbox + "/",
        offsecuritymulti: securityOutbox + " /tmp/unapproved",
        targetsecuritymulti: securityOutbox + " /var/lib/ai-executive-target",
        targetsecurityprefixdash: "-" + securityOutbox,
        targetsecurityprefixplus: "+" + securityOutbox,
        targetsecuritynested: targetStore + "/unapproved",
        targetsecuritylegacy: path.join(root, "var/lib/ai-executive"),
        targetsecuritytargetparent: "/var/lib/ai-executive-target",
        targetrwbroad: path.join(root, "var/lib"),
        targetrwparent: path.join(root, "var/lib/ai-executive-target"),
        targetmixedwrites: targetStore,
      };
      const security = {
        Type: "simple",
        User: ["offuserroot", "targetuserroot"].includes(scenario) || lateIdentity ? "root" : "ai-executive",
        Group: scenario === "offbadgroup" ? "root" : "ai-executive",
        WorkingDirectory: scenario === "offbadworkdir" ? "/tmp" : app,
        UMask: "0077",
        StateDirectoryMode: ["offstateworld", "targetstateworld"].includes(scenario) || lateProtection ? "0777" :
          (["offstatedirmode0755", "targetstatedirmode0755"].includes(scenario) ||
            (["offstatedirmodedriftbuild", "targetstatedirmodedriftbuild"].includes(scenario) &&
              fs.existsSync(stateFile("statedir-mode-changed")))) ? "0755" : "0700",
        NoNewPrivileges: scenario === "targetnonewprivileges" ? "no" : "yes",
        PrivateTmp: scenario === "offprivatetmp" ? "no" : "yes",
        PrivateDevices: "yes",
        ProtectHome: scenario === "offprotecthome" ? "no" : "yes",
        ProtectKernelTunables: "yes",
        ProtectKernelModules: "yes",
        ProtectKernelLogs: "yes",
        ProtectControlGroups: "yes",
        ProtectClock: "yes",
        ProtectHostname: "yes",
        RestrictSUIDSGID: "yes",
        LockPersonality: "yes",
        CapabilityBoundingSet: scenario === "offcapabilities" ? "CAP_SYS_ADMIN" : "",
        AmbientCapabilities: "",
        RestrictAddressFamilies: "AF_UNIX AF_INET AF_INET6",
        ProtectProc: "invisible",
        RestrictNamespaces: "yes",
        RestrictRealtime: "yes",
        SystemCallArchitectures: "native",
        LimitCORE: "0",
        DynamicUser: "no",
        SupplementaryGroups: scenario === "offextramembers" ? "root" : "",
        RootDirectory: scenario === "offrootdir" ? "/srv/unapproved" : "",
        RootImage: "",
        BindPaths: scenario === "offbindpaths" ? "/etc:/mnt/other" : "",
        BindReadOnlyPaths: "",
        TemporaryFileSystem: (["offtmpfsoverlay", "targettmpfsoverlay"].includes(scenario) ||
          lateMount) ? targetStore + ":mode=0777" : "",
        MountImages: (["offmountimage", "targetmountimage"].includes(scenario) ||
          lateImage) ? "/tmp/unreviewed.raw:" + targetStore : "",
        ExtensionImages: scenario === "offextensionimage" ? "/tmp/unreviewed.raw" : "",
        ExtensionDirectories: scenario === "targetextensiondir" ? "/tmp/unreviewed-ext" : "",
        InaccessiblePaths: scenario === "offinaccessiblepaths" ? targetStore : "",
        ReadOnlyPaths: scenario === "targetreadonlypaths" ? targetStore : "",
        CacheDirectory: scenario === "targetcachedir" ? "unapproved-cache" : "",
        LogsDirectory: "",
        RuntimeDirectory: "",
        ConfigurationDirectory: "",
      };
      const valueFor = prop => (Object.hasOwn(security, prop) ? security[prop] :
        prop === "ExecStart" ? (
          execChanged ? expectedExec.replace("start --hostname 127.0.0.1", "start --hostname 0.0.0.0") : expectedExec) :
        prop === "ExecStartEx" ?
          (scenario === "offexecxmissing" ? "" : scenario === "offexecxchangedargv" ?
            expectedExecEx.replace("start --hostname 127.0.0.1", "start --hostname 0.0.0.0") :
            execChanged ? expectedExecEx.replace("start --hostname 127.0.0.1", "start --hostname 0.0.0.0") :
            expectedExecEx) :
        prop === "ExecStartPost" && scenario === "offextrahook" ?
          "{ path=/usr/bin/touch ; argv[]=/usr/bin/touch /tmp/unreviewed ; ignore_errors=no ; start_time=[n/a] ; stop_time=[n/a] ; pid=0 ; code=(null) ; status=0/0 }" :
        prop === "User" ? "ai-executive" :
        prop === "WorkingDirectory" ? app :
        prop === "EnvironmentFiles" ?
          envfile + " (ignore_errors=no)" +
          (["targetextraenvfile", "offextraenvfile"].includes(scenario) ||
            (["targetsystemddriftbuild", "offsystemddriftbuild"].includes(scenario) &&
              fs.existsSync(stateFile("unit-env-changed")))
            ? " " + extraFile + " (ignore_errors=no)" : "") :
        prop === "Environment" ?
          defaults + (scenario === "targetenvassignment" ?
            " AI_EXECUTIVE_TARGET_STAGING_HTTP_ENABLED=false" : "") :
        prop === "PassEnvironment" && scenario === "targetpassenvironment" ?
          "AI_EXECUTIVE_TARGET_STAGING_HTTP_ENABLED" :
        prop === "UnsetEnvironment" && scenario === "targetunsetenvironment" ?
          "AI_EXECUTIVE_TARGET_STAGING_HTTP_ENABLED" :
        prop === "PAMName" && scenario === "targetpam" ? "login" :
        prop === "ProtectSystem" ?
          (["targetweakprotect", "offweakprotect"].includes(scenario) ||
            (scenario === "offweakprotectbuild" &&
              fs.existsSync(stateFile("sandbox-changed"))) ? "full" : "strict") :
        prop === "StateDirectory" ?
          (scenario === "targetstateextra" ? "ai-executive ai-executive-target unexpected" :
            scenario.startsWith("target") && scenario !== "targetunit" ?
              "ai-executive ai-executive-target" : "ai-executive") :
        prop === "ReadWritePaths" ? (readWritePaths[scenario] ?? "") : "");
      const requested = args.flatMap((arg, i) => arg === "-p" ? [args[i + 1]] : []);
      if (args.includes("--value")) console.log(valueFor(prop));
      else {
        let values = requested.map(key => key + "=" + valueFor(key));
        if (scenario === "offsecuritymissing")
          values = values.filter(line => !line.startsWith("StateDirectoryMode="));
        if (scenario === "offmountpropertymissing")
          values = values.filter(line => !line.startsWith("TemporaryFileSystem="));
        if (scenario === "offsecurityduplicate") values.push("User=root");
        console.log(values.join("\n"));
      }
      break;
    }
    if (verb === "stop") {
      if (scenario === "targettmpfsdriftpoststart" && get("head") === target &&
          fs.existsSync(stateFile("target-started")) &&
          !fs.existsSync(stateFile("mount-changed"))) {
        set("mount-changed", "1");
        log("unit-mount-changed-after-first-start");
      }
      if (scenario === "targetexecflagsdriftpoststart" && get("head") === target &&
          fs.existsSync(stateFile("target-started")) &&
          !fs.existsSync(stateFile("exec-flags-changed"))) {
        set("exec-flags-changed", "1");
        log("unit-exec-flags-changed-after-first-start");
      }
      if (scenario === "targethardeningdriftpoststart" && get("head") === target &&
          fs.existsSync(stateFile("target-started")) &&
          !fs.existsSync(stateFile("hardening-changed"))) {
        set("hardening-changed", "1");
        log("unit-hardening-changed-after-first-start");
      }
      if (scenario === "targetexecdriftpoststart" && get("head") === target &&
          fs.existsSync(stateFile("target-started")) &&
          !fs.existsSync(stateFile("exec-changed"))) {
        set("exec-changed", "1");
        log("unit-exec-changed-after-first-start");
      }
      set("service", "inactive"); log("stop"); break;
    }
    if (verb === "start") {
      if (scenario === "rowloss" && get("head") === target && !fs.existsSync(stateFile("deleted"))) {
        const db = new DatabaseSync(dbFile);
        try { db.prepare("DELETE FROM entities WHERE id = 'task:keep'").run(); }
        finally { db.close(); }
        set("deleted", "1");
      }
      if (["sessionretention", "sessionloss", "intervalloss"].includes(scenario) &&
          get("head") === target && !fs.existsSync(stateFile("retention-run"))) {
        const db = new DatabaseSync(dbFile);
        try {
          db.exec("BEGIN IMMEDIATE");
          try {
            if (scenario === "sessionretention") {
              // Follow the same finish/retention rules as lib/work-sessions.ts:
              // complete the active session, delete intervals of expired completed
              // sessions, then retain the 1000 most recent completed sessions.
              db.prepare("UPDATE work_sessions SET state='completed',completed_at=? WHERE id=?")
                .run(20000, "session:active");
              const expired = db.prepare(`SELECT id FROM work_sessions WHERE workspace_id=? AND state='completed'
                ORDER BY completed_at DESC LIMIT -1 OFFSET 1000`).all("personal");
              for (const item of expired)
                db.prepare("DELETE FROM work_session_intervals WHERE session_id=?").run(item.id);
              db.prepare(`DELETE FROM work_sessions WHERE workspace_id=? AND state='completed' AND id IN
                (SELECT id FROM work_sessions WHERE workspace_id=? AND state='completed'
                ORDER BY completed_at DESC LIMIT -1 OFFSET 1000)`).run("personal", "personal");
            } else if (scenario === "sessionloss") {
              db.prepare("DELETE FROM work_session_intervals WHERE session_id=?").run("session:active");
              db.prepare("DELETE FROM work_sessions WHERE id=?").run("session:active");
            } else {
              db.prepare("DELETE FROM work_session_intervals WHERE id=?").run("interval:1");
            }
            db.exec("COMMIT");
          } catch (error) { db.exec("ROLLBACK"); throw error; }
        } finally { db.close(); }
        set("retention-run", "1");
        log("session-retention-" + scenario);
      }
      if (scenario === "outboxcompact" && get("head") === target && !fs.existsSync(stateFile("compacted"))) {
        // Trigger a real SQLite compaction on first start of the new version.
        const db = new DatabaseSync(dbFile);
        try {
          db.prepare(`INSERT INTO semantic_index_outbox(object_type, object_id, workspace_id, operation)
            VALUES ('claim', 'claim-overflow', 'personal', 'update')`).run();
          const row = db.prepare("SELECT COUNT(*) AS n FROM semantic_index_outbox").get();
          if (row.n !== 1) throw new Error("expected production-style queue compaction");
        } finally { db.close(); }
        set("compacted", "1");
        log("outbox-compacted");
      }
      if (["mailretention", "mailloss", "maildisable"].includes(scenario) &&
          get("head") === target && !fs.existsSync(stateFile("mail-pruned"))) {
        const db = new DatabaseSync(dbFile);
        try {
          if (scenario === "maildisable")
            db.prepare("DELETE FROM mail_sync_accounts WHERE account_id='acct'").run();
          else {
            db.prepare("DELETE FROM mail_sync_messages WHERE message_id='expired'").run();
            if (scenario === "mailloss")
              db.prepare("DELETE FROM mail_sync_messages WHERE message_id='current'").run();
          }
        } finally { db.close(); }
        set("mail-pruned", "1");
      }
      if (scenario.startsWith("target")) {
        // Observe the *effective* EnvironmentFile on every service start.
        // In particular, an old-code rollback must not reload rejected flags.
        const env = fs.readFileSync(path.join(root, "etc/ai-executive/ai-executive.env"), "utf8");
        const enabled = env.split(/\r?\n/).filter(line =>
          /^AI_EXECUTIVE_TARGET_[A-Z0-9_]+_ENABLED=true$/.test(line)).length;
        log("start-with-target-flags:" + enabled);
      }
      if (scenario === "targetc3bcheckfailonce" && get("head") === target) {
        const proof=path.join(root,"var/backups/ai-executive/.inbox-ai-first-consent-pending");
        if (fs.existsSync(proof)) {
          console.error("first-consent recovery proof survived into service start");
          process.exit(93);
        }
        log("c3b-proof-absent-at-start");
      }
      if (scenario.startsWith("target") && get("head") === target) set("target-started", "1");
      set("service", "active"); log("start-" + get("head").slice(0,1)); break;
    }
    process.exit(8);
  }
  case "git": {
    const verb = args[0];
    if (verb === "branch" && args[1] === "--show-current") console.log("main");
    else if (verb === "status" && args[1] === "--porcelain") {}
    else if (verb === "rev-parse") console.log(args[1] === "FETCH_HEAD" ? target : get("head"));
    else if (verb === "fetch" || verb === "merge-base" || verb === "diff") {}
    else if (verb === "show") {
      const spec = args[1] || "";
      if (!spec.startsWith(target + ":")) process.exit(8);
      const file = spec.slice(target.length + 1);
      if (!["scripts/target-profile-env.mjs", "scripts/target-build-profile.mjs",
            "lib/target-personal-profile.ts"].includes(file))
        process.exit(8);
      process.stdout.write(fs.readFileSync(new URL("../../" + file, import.meta.url)));
      log("target-profile-source");
    }
    else if (verb === "cat-file" && args[1] === "-e") {
      // Synthetic pre-feature -> revocation-feature transition. Earlier deploy
      // tests intentionally do not advertise this module in either commit.
      if (["firstrolloutunhealthy", "firstrolloutpartialcopy"].includes(scenario) &&
          args[2] === target + ":lib/owner-session-revocation.ts") break;
      if (scenario.startsWith("targetc3b") &&
          args[2] === target + ":lib/target-inbox-ai-consent-fence.ts") break;
      // On the subsequent B -> C deploy the previous B commit already
      // contains the consent fence. A (before first rollout) never did.
      if (scenario.startsWith("targetc3b") &&
          get("head") === "b".repeat(40) &&
          args[2] === "b".repeat(40) + ":lib/target-inbox-ai-consent-fence.ts") break;
      // The existing owner-cookie cutoff is already live on the C-3b
      // first rollout. Only the explicit stopped-recovery fixture needs to
      // model the otherwise unrelated, already-provisioned cutoff.
      if (scenario.startsWith("targetc3b") &&
          process.env.LUMI_TEST_RECOVERY_MODE === "true" &&
          [get("head"),target].some(sha =>
            args[2] === sha + ":lib/owner-session-revocation.ts")) break;
      process.exit(1);
    } else if (verb === "merge" && args[1] === "--ff-only") {
      set("head", target); log("merge");
      if (["firstrolloutunhealthy", "firstrolloutpartialcopy"].includes(scenario)) {
        // The target commit introduces the real provisioning CLI and its
        // dependencies; copy only into this temporary synthetic checkout.
        for (const file of [
          "scripts/owner-session-revocation-init.mjs",
          "scripts/target-staging-ts-loader.mjs",
          "lib/owner-session-revocation.ts", "lib/data-dir.ts",
        ]) {
          const destination = path.join(app, file);
          fs.mkdirSync(path.dirname(destination), { recursive: true });
          fs.copyFileSync(new URL("../../" + file, import.meta.url), destination);
        }
      }
    } else if (verb === "reset" && args[1] === "--hard") {
      set("head", before); log("reset");
    } else process.exit(8);
    break;
  }
  case "pnpm":
    if (args[0] === "install") { log("install"); break; }
    if (args[0] === "build") {
      log("build-" + get("head").slice(0, 1));
      log("build-shell:" + (process.env.NEXT_PUBLIC_LUMI_DESIGN_V1_PREVIEW ?? "absent"));
      if (["offtmpfsdriftbuild", "targetmountdriftbuild"].includes(scenario) &&
          get("head") === target && !fs.existsSync(stateFile("mount-changed"))) {
        set("mount-changed", "1");
        log("unit-mount-changed-during-build");
      }
      if (["offuserdriftbuild", "targetuserdriftbuild"].includes(scenario) &&
          get("head") === target && !fs.existsSync(stateFile("identity-changed"))) {
        set("identity-changed", "1");
        log("unit-identity-changed-during-build");
      }
      if (scenario === "offhardeningdriftbuild" &&
          get("head") === target && !fs.existsSync(stateFile("hardening-changed"))) {
        set("hardening-changed", "1");
        log("unit-hardening-changed-during-build");
      }
      if (["offexecflagsdriftbuild", "targetexecflagsdriftbuild"].includes(scenario) &&
          get("head") === target && !fs.existsSync(stateFile("exec-flags-changed"))) {
        set("exec-flags-changed", "1");
        log("unit-exec-flags-changed-during-build");
      }
      if (["offexecdriftbuild", "targetexecdriftbuild"].includes(scenario) &&
          get("head") === target &&
          !fs.existsSync(stateFile("exec-changed"))) {
        set("exec-changed", "1");
        log("unit-exec-changed-during-build");
      }
      if (["offstatedirmodedriftbuild", "targetstatedirmodedriftbuild"].includes(scenario) &&
          get("head") === target && !fs.existsSync(stateFile("statedir-mode-changed"))) {
        set("statedir-mode-changed", "1");
        log("statedir-mode-changed-during-build");
      }
      if (scenario === "offweakprotectbuild" && get("head") === target &&
          !fs.existsSync(stateFile("sandbox-changed"))) {
        set("sandbox-changed", "1");
        log("sandbox-changed-during-build");
      }
      if (["targetsystemddriftbuild", "offsystemddriftbuild"].includes(scenario) &&
          get("head") === target &&
          !fs.existsSync(stateFile("unit-env-changed"))) {
        set("unit-env-changed", "1");
        log("unit-env-changed-during-build");
      }
      if (scenario === "offenvdriftbuild" && get("head") === target &&
          !fs.existsSync(stateFile("env-changed"))) {
        const envFile = path.join(root, "etc/ai-executive/ai-executive.env");
        fs.appendFileSync(envFile, "AI_EXECUTIVE_TARGET_STAGING_HTTP_ENABLED=true\n");
        set("env-changed", "1");
        log("env-changed-during-build");
      }
      if (scenario === "targetbuildidentitydrift" && get("head") === target &&
          !fs.existsSync(stateFile("build-identity-drift"))) {
        // A different, internally valid target replaces the archive-checked
        // store during a long offline build. The final pre-start check must
        // detect it BEFORE any target-enabled service receives requests.
        const store = path.join(root, "var/lib/ai-executive-target/personal-v1/lumi-target.sqlite");
        fs.writeFileSync(store, "different-owner\n30cee2ba-feba-4f75-a5db-5fa21ab36ad0");
        set("build-identity-drift", "1");
        log("target-build-identity-drift");
      }
      if (scenario === "mailprestartloss" && get("head") === target &&
          !fs.existsSync(stateFile("mail-consent-deleted"))) {
        // Fault injection: code/build work corrupts owner sync consent while
        // the service is stopped; deployment must detect it before startup.
        const db = new DatabaseSync(dbFile);
        try { db.prepare("DELETE FROM mail_sync_accounts WHERE account_id='acct'").run(); }
        finally { db.close(); }
        set("mail-consent-deleted", "1");
        log("mail-prestart-consent-loss");
      }
      if (scenario === "buildfail" && get("head") === before) {
        // The old-version rebuild runs from the EXIT trap, not from the mainline.
        // Probe with an independent flock FD; it MUST NOT be able to acquire it.
        const probe = spawnSync("flock", ["-n", process.env.LUMI_TEST_LOCK_FILE, "true"]);
        if (probe.status === 0) {
          console.error("rollback lock unexpectedly released before build");
          process.exit(91);
        }
        log("rollback-lock-held");
      }
      if (scenario === "targetbuildfail" && get("head") === target) {
        console.error("synthetic target-enabled build failure");
        process.exit(17);
      }
      if (scenario === "buildfail" && get("head") === target &&
          !fs.existsSync(stateFile("buildfailed"))) {
        set("buildfailed", "1");
        console.error("simulated build failure");
        process.exit(17);
      }
      const next = path.join(app, ".next");
      fs.mkdirSync(path.join(next, "server"), { recursive: true });
      fs.writeFileSync(path.join(next, "BUILD_ID"), get("head"));
      fs.chmodSync(path.join(next, "BUILD_ID"), 0o600);
      break;
    }
    process.exit(8);
  case "runuser": {
    if (args[0] !== "-u" || args[1] !== "ai-executive" || args[2] !== "--") process.exit(8);
    const exec = args[3], rest = args.slice(4);
    if (scenario.startsWith("targetc3b") && exec === "env" &&
        rest.includes(path.join(app,"scripts/owner-session-revocation-init.mjs"))) {
      log("owner-cutoff-check");
      const cutoff=path.join(root,"var/lib/ai-executive/owner-session-valid-from.sqlite");
      if (!fs.existsSync(cutoff) || !rest.includes("--check")) process.exit(1);
      break;
    }
    if (scenario === "mailsnapshoterror" && get("head") === target &&
        rest[0] === "-" && rest[1] === dbFile) {
      console.error("simulated read-only Gmail snapshot error");
      process.exit(29);
    }
    if (scenario.startsWith("target") && exec === "env" &&
        rest[0] === "AI_EXECUTIVE_DATA_DIR=" + path.join(root, "var/lib/ai-executive") &&
        rest[1] === process.execPath &&
        rest[2] === path.join(app, "scripts/target-store-provision.mjs") &&
        rest[3] === "--check") {
      log("target-check");
      const directory = rest[4];
      const expected = path.join(root, "var/lib/ai-executive-target/personal-v1");
      if (directory !== expected || get("service") !== "inactive") process.exit(9);
      if (scenario === "targetpostfail" && fs.existsSync(stateFile("target-started"))) {
        console.error("synthetic post-start target preflight failure");
        process.exit(40);
      }
      const names = fs.readdirSync(directory).sort();
      if (names.join(",") !== ["lumi-target.journal", "lumi-target-witness.sqlite", "lumi-target.sqlite"].sort().join(","))
        process.exit(41);
      const [owner, generation] = fs.readFileSync(path.join(directory, "lumi-target.sqlite"), "utf8").split("\n");
      console.log([
        "AI_EXECUTIVE_TARGET_STAGING_DIRECTORY=" + directory,
        "AI_EXECUTIVE_TARGET_STAGING_OWNER_USER_ID=" + owner,
        "AI_EXECUTIVE_TARGET_STAGING_RESTORE_GENERATION=" +
          (scenario === "targetgeneration" ? "different-generation" : generation),
      ].join("\n"));
      break;
    }
    if (scenario.startsWith("target") && exec === "env" &&
        rest[0] === "AI_EXECUTIVE_DATA_DIR=" + path.join(root, "var/lib/ai-executive") &&
        rest[1] === process.execPath &&
        rest.includes(path.join(app, "scripts/target-staging-upgrade-inbox.mjs"))) {
      // Synthetic C-3a v26 -> v27 Inbox upgrade CLI: exact argv contract.
      const expectedDirectory = path.join(root, "var/lib/ai-executive-target/personal-v1");
      const tail = rest.slice(rest.indexOf(path.join(app, "scripts/target-staging-upgrade-inbox.mjs")) + 1);
      const loader = rest.indexOf("--experimental-loader");
      if (loader < 0 || rest[loader + 1] !== path.join(app, "scripts/target-staging-ts-loader.mjs") ||
          tail.length !== 5 || !["--apply", "--check"].includes(tail[0]) ||
          tail[1] !== "--directory" || tail[2] !== expectedDirectory ||
          tail[3] !== "--generation" || get("service") !== "inactive") process.exit(9);
      const store = path.join(expectedDirectory, "lumi-target.sqlite");
      const [owner, generation, schema] = fs.readFileSync(store, "utf8").split("\n");
      if (tail[4] !== generation) process.exit(9);
      log("target-inbox-" + tail[0].slice(2));
      if (tail[0] === "--check") {
        console.log(JSON.stringify({ ok: schema === "schema=27", mode: "check" }));
        process.exit(schema === "schema=27" ? 0 : 1);
      }
      if (scenario === "targetinboxapplyfail") {
        console.log(JSON.stringify({ ok: false, reason: "unavailable" }));
        process.exit(1);
      }
      if (schema === "schema=27") {
        console.log(JSON.stringify({ ok: true, status: "already_current" }));
        break;
      }
      if (schema !== "schema=26") process.exit(1);
      fs.writeFileSync(store, [owner, generation, "schema=27"].join("\n"));
      fs.appendFileSync(path.join(expectedDirectory, "lumi-target.journal"), "\nschema_upgrade 26->27");
      if (scenario === "targetinboxcheckfail") {
        // Committed write that is not confirmed current: must stay stopped.
        fs.writeFileSync(store, [owner, generation, "schema=27-unconfirmed"].join("\n"));
      }
      log("target-inbox-upgraded");
      console.log(JSON.stringify({ ok: true, status: "upgraded" }));
      break;
    }
    if (scenario.startsWith("targetc3b") && exec === "env" &&
        rest[0] === "AI_EXECUTIVE_DATA_DIR=" + path.join(root, "var/lib/ai-executive") &&
        rest.includes(path.join(app,"scripts/target-inbox-ai-fence-provision.mjs"))) {
      const i=rest.indexOf(path.join(app,"scripts/target-inbox-ai-fence-provision.mjs"));
      const mode=rest[i+1],tail=rest.slice(i+2);
      const expectedDir=path.join(root,"var/lib/ai-executive-target/personal-v1");
      const fence=path.join(root,"var/lib/ai-executive-target/inbox-ai-consent-fence.sqlite");
      const targetGrant=stateFile("c3b-target-grant"),grant=stateFile("c3b-fence-grant");
      if(get("service")!=="inactive"||tail[0]!=="--directory"||
         tail[1]!==expectedDir)process.exit(9);
      if(mode!=="--provision" && (tail.length!==6||tail[2]!=="--owner"||
          tail[3]!=="owner-01"||tail[4]!=="--generation"||
          tail[5]!=="2a10b529-66a4-4790-a600-a27f2d996a0f"))process.exit(9);
      if(mode==="--first-grant" && !rest.includes("LUMI_INBOX_AI_FIRST_ROLLOUT=1"))
        process.exit(9);
      if(mode==="--provision"){
        if(fs.existsSync(fence))process.exit(1);
        fs.writeFileSync(fence,"synthetic durable fence",{mode:0o600});
        log("c3b-provision");
        break;
      }
      if(!fs.existsSync(fence))process.exit(1);
      if(mode==="--first-grant"){
        log("c3b-first-grant");
        if(fs.existsSync(targetGrant)&&get("c3b-target-grant")!=="on:1")process.exit(1);
        if(fs.existsSync(grant)&&get("c3b-fence-grant")!=="on:1")process.exit(1);
        set("c3b-target-grant","on:1");
        if(scenario==="targetc3bgrantfail" && !fs.existsSync(stateFile("grantfail-once"))){
          set("grantfail-once","1");process.exit(1);
        }
        set("c3b-fence-grant","on:1");
        break;
      }
      if(mode==="--check"){
        log("c3b-check");
        if(!fs.existsSync(targetGrant)||!fs.existsSync(grant)||
            get("c3b-target-grant")!==get("c3b-fence-grant")){
          console.error("synthetic mismatched owner consent");
          process.exit(1);
        }
        if (scenario==="targetc3bcheckfailonce" &&
            !fs.existsSync(stateFile("c3b-transient-check-failed"))) {
          set("c3b-transient-check-failed","1");
          console.error("synthetic transient --check failure AFTER both durable grants");
          process.exit(1);
        }
        break;
      }
      process.exit(8);
    }
    if (exec === "test") {
      const file = rest[1], mode = rest[0];
      const perm = fs.statSync(file).mode & 0o777;
      process.exit(mode === "-r" ? ((perm & 0o040) ? 0 : 1) :
                   mode === "-x" ? ((perm & 0o010) ? 0 : 1) : 8);
    }
    run(exec, rest);
    break;
  }
  case "cp": {
    if (scenario === "targetidentityswap" &&
        args[args.length - 2] === path.join(root, "var/lib/ai-executive-target/personal-v1") &&
        !fs.existsSync(stateFile("identity-swapped"))) {
      // The first semantic check passed, but a valid *different* owner and
      // generation now replace the quiesced source just before its copy.
      // Pure --check would still succeed; the env-bound comparison must not.
      const source = path.join(root, "var/lib/ai-executive-target/personal-v1/lumi-target.sqlite");
      fs.writeFileSync(source, "other-owner\n" + "54cfe278-7d10-43cc-8899-0eaa49e7d737");
      set("identity-swapped", "1");
      log("target-identity-swapped");
    }
    if ((scenario === "partialcopy" ||
         (scenario === "firstrolloutpartialcopy" && !fs.existsSync(stateFile("copyfailed")))) &&
        args[args.length - 2] === path.join(root, "var/lib/ai-executive")) {
      if (scenario === "firstrolloutpartialcopy") set("copyfailed", "1");
      const destination = args[args.length - 1];
      fs.mkdirSync(destination, { recursive: true });
      fs.writeFileSync(path.join(destination, "incomplete"), Buffer.alloc(512 * 1024));
      console.error("simulated ENOSPC while copying");
      process.exit(28);
    }
    if (scenario === "targetbackupcorrupt" &&
        args[args.length - 2] === path.join(root, "var/lib/ai-executive-target/personal-v1")) {
      const copied = spawnSync("/bin/cp", args, { stdio: "inherit" });
      if (copied.status !== 0) process.exit(copied.status || 1);
      fs.appendFileSync(path.join(args[args.length - 1], "lumi-target.journal"), "tampered");
      break;
    }
    if (scenario === "corruptcopy" && args[args.length - 2] === path.join(root, "etc/ai-executive/ai-executive.env")) {
      const saved = spawnSync("/bin/cp", args, { stdio: "inherit" });
      if (saved.status !== 0) process.exit(saved.status || 1);
      fs.appendFileSync(args[args.length - 1], "tampered\n");
      break;
    }
    run("/bin/cp", args);
    break;
  }
  case "curl": {
    if (get("service") !== "active") process.exit(7);
    const url = args[args.length - 1];
    if (url.startsWith("https://")) fs.appendFileSync(stateFile("https-urls"), url + "\n");
    if (scenario === "httpsfail" && get("head") === target &&
        url.startsWith("https://")) process.exit(22);
    // The first deployment must fail ALL 60 readiness retries, not merely
    // the first request. The explicitly selected synthetic recovery can then
    // succeed without changing production script behavior.
    if (scenario === "firstrolloutunhealthy" && get("head") === target &&
        url.includes("/manifest.webmanifest") &&
        process.env.LUMI_TEST_RECOVERY_MODE !== "true") process.exit(22);
    if (scenario === "unhealthy" && get("head") === target &&
        url.includes("/manifest.webmanifest")) process.exit(22);
    const code = url.includes("/api/store") ? 401 : 200;
    if (args.includes("-w")) process.stdout.write(String(code));
    break;
  }
  default:
    console.error("unexpected test shim: " + name);
    process.exit(8);
}
