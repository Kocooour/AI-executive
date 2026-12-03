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

function fixture(saved, { denyRead = false, denyWrite = false, denyStorage = false, noMeta = false, systemDark = false } = {}) {
  let value = saved;
  let writes = 0;
  let metaColor;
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
  return { document, context, getStorage, mediaQueries, get value() { return value; }, get writes() { return writes; }, get metaColor() { return metaColor; } };
}

function assertApplied(f, expected, noMeta = false) {
  assert.equal(f.document.documentElement.dataset.theme, expected);
  assert.equal(f.document.documentElement.style.colorScheme, expected === "night" ? "dark" : "light");
  assert.equal(f.metaColor, noMeta ? undefined : EXPECTED_THEME_COLOR[expected]);
  // Assert outside the bootstrap try/catch: a thrown mock assertion could be swallowed.
  assert.deepEqual(f.mediaQueries, [], "V2 theme must not consult system preference");
}

for (const [saved, expected] of [
  [null, "night"], ["system", "night"], ["dark", "night"],
  ["garbage", "night"], ["", "night"], ["night", "night"], ["light", "light"],
]) {
  test(`V2 bootstrap and runtime migrate ${JSON.stringify(saved)} to ${expected}`, () => {
    assert.equal(normalizeThemePreference(saved), expected);
    const boots = [false, true].map((systemDark) => {
      const boot = fixture(saved, { systemDark });
      runInNewContext(themeBootstrapScript, boot.context);
      assertApplied(boot, expected);
      return boot;
    });
    const runtime = fixture(saved);
    const mode = migrateThemePreference(runtime.getStorage);
    assert.equal(mode, expected);
    applyThemePreference(mode, runtime.document);
    assertApplied(runtime, expected);
    for (const f of [...boots, runtime]) {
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
]) {
  test(`bootstrap and runtime remain usable with ${JSON.stringify(options)} (${saved})`, () => {
    const boot = fixture(saved, options);
    const runtime = fixture(saved, options);
    runInNewContext(themeBootstrapScript, boot.context);
    const mode = migrateThemePreference(runtime.getStorage);
    applyThemePreference(mode, runtime.document);
    assert.equal(mode, expected);
    assertApplied(boot, expected, options.noMeta);
    assertApplied(runtime, expected, options.noMeta);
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
