import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import {
  applyThemePreference,
  migrateThemePreference, normalizeThemePreference, themeBootstrapScript,
} from "../lib/theme-preference.ts";

// Assert the approved contract independently of implementation constants.
const STORAGE_KEY = "ai-executive-theme";
const EXPECTED_THEME_COLOR = { night: "#140A2A", light: "#FFFFFF" };
const EXPECTED_MANIFEST = { night: "/manifest.webmanifest", light: "/manifest-light.webmanifest" };

function fixture(saved, { denyRead = false, denyWrite = false, denyStorage = false, noMeta = false, noManifest = false, systemDark = false } = {}) {
  let value = saved;
  let writes = 0;
  let metaColor;
  let manifestHref;
  const mediaQueries = [];
  const storage = {
    getItem(key) {
      assert.equal(key, STORAGE_KEY);
      if (denyRead) throw new Error("storage read denied");
      return value;
    },
    setItem(key, next) {
      assert.equal(key, STORAGE_KEY);
      writes++;
      if (denyWrite) throw new Error("storage write denied");
      value = next;
    },
  };
  const getStorage = () => {
    if (denyStorage) throw new Error("storage unavailable");
    return storage;
  };
  const document = {
    documentElement: { dataset: {}, style: {} },
    querySelector(selector) {
      if (selector === 'link[rel="manifest"]') return noManifest ? null : { setAttribute(name, href) {
        assert.equal(name, "href");
        manifestHref = href;
      } };
      assert.equal(selector, 'meta[name="theme-color"]');
      return noMeta ? null : { setAttribute(name, color) {
        assert.equal(name, "content");
        metaColor = color;
      } };
    },
  };
  const context = {
    document,
    get localStorage() { return getStorage(); },
    matchMedia(query) {
      mediaQueries.push(query);
      return { matches: systemDark, media: query };
    },
  };
  context.window = context;
  return { document, context, getStorage, mediaQueries, get value() { return value; }, get writes() { return writes; }, get metaColor() { return metaColor; }, get manifestHref() { return manifestHref; } };
}

// Runtime helpers execute in the Node module realm, not the bootstrap VM.
// Install the same recording browser globals for synchronous calls, then
// restore the original descriptors (including any native storage getter).
function withBrowserGlobals(f, callback) {
  const keys = ["window", "document", "localStorage", "matchMedia", "self"];
  const previous = new Map(keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  const installed = [];
  try {
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(f.context, key === "self" ? "window" : key);
      Object.defineProperty(globalThis, key, { ...descriptor, configurable: true });
      installed.push(key);
    }
    return callback();
  } finally {
    for (const key of installed.reverse()) {
      const descriptor = previous.get(key);
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
}

function runRuntime(f, saved, expected, noMeta = false) {
  withBrowserGlobals(f, () => {
    assert.equal(normalizeThemePreference(saved), expected);
    const mode = migrateThemePreference(f.getStorage);
    assert.equal(mode, expected);
    applyThemePreference(mode, f.document);
  });
  assertApplied(f, expected, noMeta);
}

function assertApplied(f, expected, noMeta = false, noManifest = false) {
  assert.equal(f.document.documentElement.dataset.theme, expected);
  assert.equal(f.document.documentElement.style.colorScheme, expected === "night" ? "dark" : "light");
  assert.equal(f.metaColor, noMeta ? undefined : EXPECTED_THEME_COLOR[expected]);
  assert.equal(f.manifestHref, noManifest ? undefined : EXPECTED_MANIFEST[expected]);
  // Assert outside the bootstrap try/catch: a thrown mock assertion could be swallowed.
  assert.deepEqual(f.mediaQueries, [], "V2 theme must not consult system preference");
}

for (const [saved, expected] of [
  [null, "night"], ["system", "night"], ["dark", "night"],
  ["garbage", "night"], ["", "night"], ["night", "night"], ["light", "light"],
]) {
  test(`V2 bootstrap and runtime migrate ${JSON.stringify(saved)} to ${expected}`, () => {
    const boots = [false, true].map((systemDark) => {
      const boot = fixture(saved, { systemDark });
      runInNewContext(themeBootstrapScript, boot.context);
      assertApplied(boot, expected);
      return boot;
    });
    const runtimes = [false, true].map((systemDark) => {
      const runtime = fixture(saved, { systemDark });
      runRuntime(runtime, saved, expected);
      return runtime;
    });
    for (const f of [...boots, ...runtimes]) {
      assert.equal(f.value, expected);
      assert.equal(f.writes, saved === expected ? 0 : 1);
      // Fresh context with the persisted value, not just an in-memory re-render.
      for (const systemDark of [false, true]) {
        const reload = fixture(f.value, { systemDark });
        runInNewContext(themeBootstrapScript, reload.context);
        assertApplied(reload, expected);
        assert.equal(reload.writes, 0);
      }
    }
  });
}

for (const [saved, options, expected] of [
  ["light", { denyStorage: true }, "night"],
  ["light", { denyRead: true }, "night"],
  ["dark", { denyWrite: true }, "night"],
  ["light", { denyWrite: true }, "light"],
  ["light", { noMeta: true }, "light"],
  ["light", { noManifest: true }, "light"],
]) {
  test(`bootstrap and runtime remain usable with ${JSON.stringify(options)} (${saved})`, () => {
    for (const systemDark of [false, true]) {
      const boot = fixture(saved, { ...options, systemDark });
      const runtime = fixture(saved, { ...options, systemDark });
      runInNewContext(themeBootstrapScript, boot.context);
      assertApplied(boot, expected, options.noMeta, options.noManifest);
      withBrowserGlobals(runtime, () => {
        const mode = migrateThemePreference(runtime.getStorage);
        assert.equal(mode, expected);
        applyThemePreference(mode, runtime.document);
      });
      assertApplied(runtime, expected, options.noMeta, options.noManifest);
    }
  });
}

// Guard against a false positive if production starts querying system preference
// from inside a swallowed try/catch, via either global or window.matchMedia.
for (const lookup of ["matchMedia", "window.matchMedia"]) {
  test(`test fixture detects a swallowed ${lookup} consultation`, () => {
    const f = fixture("night");
    runInNewContext(themeBootstrapScript, f.context);
    runInNewContext(`try { ${lookup}("(prefers-color-scheme: dark)"); throw new Error("swallowed"); } catch {}`, f.context);
    assert.throws(() => assertApplied(f, "night"), /must not consult system preference/);
  });
}

// Exercise the real module realm, including browser guards and swallowed errors.
for (const lookup of [() => matchMedia, () => window.matchMedia, () => globalThis.matchMedia, () => self.matchMedia]) {
  test("runtime fixture records browser-global consultation and restores globals", () => {
    const f = fixture("night");
    const keys = ["window", "document", "localStorage", "matchMedia", "self"];
    const before = keys.map((key) => Object.getOwnPropertyDescriptor(globalThis, key));
    assert.throws(() => withBrowserGlobals(f, () => {
      try { lookup()("(prefers-color-scheme: dark)"); throw new Error("swallowed"); } catch {}
      throw new Error("callback failed");
    }), /callback failed/);
    assert.deepEqual(keys.map((key) => Object.getOwnPropertyDescriptor(globalThis, key)), before);
    assert.deepEqual(f.mediaQueries, ["(prefers-color-scheme: dark)"]);
  });
}
