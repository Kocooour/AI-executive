import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import {
  DEFAULT_THEME, THEME_COLOR, THEME_STORAGE_KEY, applyThemePreference,
  migrateThemePreference, normalizeThemePreference, themeBootstrapScript,
} from "../lib/theme-preference.ts";

function fixture(saved, { denyRead = false, denyWrite = false, denyStorage = false, noMeta = false } = {}) {
  let value = saved;
  let writes = 0;
  let metaColor;
  const storage = {
    getItem(key) {
      assert.equal(key, THEME_STORAGE_KEY);
      if (denyRead) throw new Error("storage read denied");
      return value;
    },
    setItem(key, next) {
      assert.equal(key, THEME_STORAGE_KEY);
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
    matchMedia() { assert.fail("V2 theme must not consult system preference"); },
  };
  return { document, context, getStorage, get value() { return value; }, get writes() { return writes; }, get metaColor() { return metaColor; } };
}

function assertApplied(f, expected, noMeta = false) {
  assert.equal(f.document.documentElement.dataset.theme, expected);
  assert.equal(f.document.documentElement.style.colorScheme, expected === "night" ? "dark" : "light");
  assert.equal(f.metaColor, noMeta ? undefined : THEME_COLOR[expected]);
}

for (const [saved, expected] of [
  [null, "night"], ["system", "night"], ["dark", "night"],
  ["garbage", "night"], ["", "night"], ["night", "night"], ["light", "light"],
]) {
  test(`V2 bootstrap and runtime migrate ${JSON.stringify(saved)} to ${expected}`, () => {
    assert.equal(normalizeThemePreference(saved), expected);
    const boot = fixture(saved);
    runInNewContext(themeBootstrapScript, boot.context);
    assertApplied(boot, expected);
    const runtime = fixture(saved);
    const mode = migrateThemePreference(runtime.getStorage);
    assert.equal(mode, expected);
    applyThemePreference(mode, runtime.document);
    assertApplied(runtime, expected);
    for (const f of [boot, runtime]) {
      assert.equal(f.value, expected);
      assert.equal(f.writes, saved === expected ? 0 : 1);
      // Fresh context with the persisted value, not just an in-memory re-render.
      const reload = fixture(f.value);
      runInNewContext(themeBootstrapScript, reload.context);
      assertApplied(reload, expected);
      assert.equal(reload.writes, 0);
    }
  });
}

for (const [saved, options, expected] of [
  ["light", { denyStorage: true }, DEFAULT_THEME],
  ["light", { denyRead: true }, DEFAULT_THEME],
  ["dark", { denyWrite: true }, DEFAULT_THEME],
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
