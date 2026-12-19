import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import {
  applyThemePreference,
  migrateThemePreference, normalizeThemePreference, themeBootstrapScript, observeThemePreference,
} from "../lib/theme-preference.ts";

// Assert the approved contract independently of implementation constants.
const STORAGE_KEY = "ai-executive-theme";
const EXPECTED_THEME_COLOR = { night: "#140A2A", light: "#FFFFFF" };
const EXPECTED_MANIFEST = { night: "/manifest.webmanifest", light: "/manifest-light.webmanifest" };

function fixture(saved, { denyRead = false, denyWrite = false, denyStorage = false, noMeta = false, noManifest = false, systemDark = false } = {}) {
  let value = saved;
  let writes = 0;
  const nodes = [];
  function createElement(tag) {
    const attrs = new Map();
    const node = {tag, getAttribute: name => attrs.get(name) ?? null,
      setAttribute: (name, value) => attrs.set(name, value),
      remove() { const i = nodes.indexOf(node); if (i >= 0) nodes.splice(i, 1); }};
    return node;
  }
  function seed(tag, key, keyValue, attr, value) {
    const node = createElement(tag);
    node.setAttribute(key, keyValue);
    node.setAttribute(attr, value);
    nodes.push(node);
  }
  if (!noMeta) seed("meta", "name", "theme-color", "content", "#140A2A");
  if (!noManifest) seed("link", "rel", "manifest", "href", "/manifest.webmanifest");
  const head = {
    appendChild(node) { nodes.push(node); return node; },
    querySelectorAll(selector) {
      const match = /^(meta|link)\[(name|rel)="([^"]+)"\]$/.exec(selector);
      assert.ok(match, selector);
      return nodes.filter(node => node.tag === match[1] && node.getAttribute(match[2]) === match[3]);
    },
  };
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
    head, createElement,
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
  return { document, context, getStorage, mediaQueries, get value() { return value; }, get writes() { return writes; }, get metaColor() { return head.querySelectorAll('meta[name="theme-color"]')[0]?.getAttribute("content"); }, get manifestHref() { return head.querySelectorAll('link[rel="manifest"]')[0]?.getAttribute("href"); } };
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

function runRuntime(f, saved, expected) {
  withBrowserGlobals(f, () => {
    assert.equal(normalizeThemePreference(saved), expected);
    const mode = migrateThemePreference(f.getStorage);
    assert.equal(mode, expected);
    applyThemePreference(mode, f.document);
  });
  assertApplied(f, expected);
}

function assertApplied(f, expected, expectedQueries = []) {
  assert.equal(f.document.documentElement.dataset.theme, expected);
  assert.equal(f.document.documentElement.style.colorScheme, expected === "night" ? "dark" : "light");
  assert.equal(f.metaColor, EXPECTED_THEME_COLOR[expected]);
  assert.equal(f.manifestHref, EXPECTED_MANIFEST[expected]);
  assert.equal(f.document.head.querySelectorAll('meta[name="theme-color"]').length, 1);
  assert.equal(f.document.head.querySelectorAll('link[rel="manifest"]').length, 1);
  // Assert outside the bootstrap try/catch: a thrown mock assertion could be swallowed.
  assert.deepEqual(f.mediaQueries, expectedQueries, "V2 theme must not consult system preference unless auto is explicitly selected");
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
      assertApplied(boot, expected);
      withBrowserGlobals(runtime, () => {
        const mode = migrateThemePreference(runtime.getStorage);
        assert.equal(mode, expected);
        applyThemePreference(mode, runtime.document);
      });
      assertApplied(runtime, expected);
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

test("bootstrap creates metadata without JSX; runtime updates the same nodes and repairs duplicates", () => {
  const f = fixture("light", {noMeta:true, noManifest:true});
  runInNewContext(themeBootstrapScript, f.context);
  assertApplied(f,"light");
  const meta = f.document.head.querySelectorAll('meta[name="theme-color"]')[0];
  const manifest = f.document.head.querySelectorAll('link[rel="manifest"]')[0];
  for (const [tag,key,value] of [["meta","name","theme-color"],["link","rel","manifest"]]) {
    const duplicate = f.document.createElement(tag);
    duplicate.setAttribute(key,value);
    f.document.head.appendChild(duplicate);
  }
  applyThemePreference("night",f.document);
  assertApplied(f,"night");
  assert.equal(f.document.head.querySelectorAll('meta[name="theme-color"]')[0],meta);
  assert.equal(f.document.head.querySelectorAll('link[rel="manifest"]')[0],manifest);
  applyThemePreference("light",f.document);
  assertApplied(f,"light");
  runInNewContext(themeBootstrapScript, f.context);
  assertApplied(f,"light");
});

test("auto remains stored; bootstrap and runtime agree for both OS schemes and denied writes", () => {
  const query = "(prefers-color-scheme: dark)";
  for (const systemDark of [false, true]) {
    const expected = systemDark ? "night" : "light";
    for (const denyWrite of [false, true]) {
      const boot = fixture("auto", {systemDark, denyWrite});
      runInNewContext(themeBootstrapScript, boot.context);
      const runtime = fixture("auto", {systemDark, denyWrite});
      withBrowserGlobals(runtime, () => {
        assert.equal(normalizeThemePreference("auto"), "auto");
        const preference = migrateThemePreference(runtime.getStorage);
        assert.equal(preference, "auto");
        applyThemePreference(preference, runtime.document);
      });
      for (const f of [boot, runtime]) {
        assertApplied(f, expected, [query]);
        assert.equal(f.value, "auto");
        assert.equal(f.writes, 0);
      }
    }
    for (const denied of [{denyRead:true}, {denyStorage:true}]) {
      const boot = fixture("auto", {systemDark, ...denied});
      const runtime = fixture("auto", {systemDark, ...denied});
      runInNewContext(themeBootstrapScript, boot.context);
      withBrowserGlobals(runtime, () => {
        applyThemePreference(migrateThemePreference(runtime.getStorage), runtime.document);
      });
      for (const f of [boot, runtime]) assertApplied(f, "night");
    }
  }
});
test("auto observes live OS changes, updates metadata and removes its listener", () => {
  const f = fixture("auto");
  const listeners = new Set();
  f.context.matchMedia = query => {
    f.mediaQueries.push(query);
    return {matches:false, addEventListener(type, cb) { assert.equal(type,"change"); listeners.add(cb); },
      removeEventListener(type, cb) { assert.equal(type,"change"); assert.ok(listeners.delete(cb)); }};
  };
  withBrowserGlobals(f, () => {
    const stop = observeThemePreference("auto", f.document);
    assert.equal(listeners.size, 1);
    assertApplied(f, "light", ["(prefers-color-scheme: dark)"]);
    for (const cb of listeners) cb({matches:true});
    assertApplied(f, "night", ["(prefers-color-scheme: dark)"]);
    for (const cb of listeners) cb({matches:false});
    assertApplied(f, "light", ["(prefers-color-scheme: dark)"]);
    stop();
    assert.equal(listeners.size, 0);
    const stopExplicit = observeThemePreference("night", f.document);
    assertApplied(f, "night", ["(prefers-color-scheme: dark)"]);
    stopExplicit();
    assert.equal(listeners.size, 0);
    assert.equal(f.value, "auto");
  });
});
