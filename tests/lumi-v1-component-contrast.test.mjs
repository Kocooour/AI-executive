import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

const root = path.join(import.meta.dirname, "..");
const css = readFileSync(path.join(root, "app/lumi-project-list-v1.css"), "utf8");
const globalCss = readFileSync(path.join(root, "app/globals.css"), "utf8");
const tokens = JSON.parse(readFileSync(path.join(root, "docs/design-system/tokens.json"), "utf8"));

function color(name, theme) {
  const item = tokens.color.tokens.find((token) => token.name === name);
  assert.ok(item, `Missing design token ${name}`);
  const result = typeof item.value === "string" ? item.value : item.value[theme];
  assert.match(result, /^(?:#[a-f\d]{6}|rgba\([^)]*\))$/i, `Missing sRGB color for ${name} (${theme})`);
  return result;
}

function channels(value) {
  if (Array.isArray(value)) return value;
  assert.match(value, /^#[a-f\d]{6}$/i);
  return [1, 3, 5].map((index) => parseInt(value.slice(index, index + 2), 16));
}

function composite(tint, base) {
  const match = /^rgba\(([\d.]+),\s*([\d.]+),\s*([\d.]+),\s*([\d.]+)\)$/.exec(tint);
  assert.ok(match, "expected a translucent V2 Area token: " + tint);
  const [r, g, b, alpha] = match.slice(1).map(Number);
  assert.ok(alpha > 0 && alpha <= 0.1);
  return channels(base).map((part, i) => part * (1 - alpha) + [r, g, b][i] * alpha);
}

const nightBases = [
  "#2B1263", "#1A0C3A", "#140A2A", color("surface", "night"), color("surface-raised", "night"),
  ...["#1A0C3A", "#140A2A"].map(base => {
    const glow = color("v2-glow-functional", "night");
    const numbers = glow.match(/[\d.]+/g).map(Number);
    return channels(base).map((part, i) => part * (1 - numbers[3]) + numbers[i] * numbers[3]);
  }),
];

function areaSurfaces(name, theme) {
  const tint = color(name, theme);
  if (theme === "light") {
    const base = color("surface", theme);
    return [{base, area: mix(tint, base, 0.72)}];
  }
  return nightBases.map(base => ({base, area: composite(tint, base)}));
}

// CSS color-mix(in srgb, ...) interpolates the gamma-encoded sRGB channels.
function mix(first, second, fraction) {
  const a = channels(first);
  const b = channels(second);
  return a.map((part, index) => part * fraction + b[index] * (1 - fraction));
}

function contrast(first, second) {
  const luminance = (value) => {
    const [r, g, b] = typeof value === "string" ? channels(value) : value;
    const [red, green, blue] = [r, g, b].map((part) => {
      const v = part / 255;
      return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  };
  const [high, low] = [luminance(first), luminance(second)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
}

function rule(sheet, selector) {
  const start = sheet.indexOf(`${selector} {`);
  assert.notEqual(start, -1, `Missing CSS selector: ${selector}`);
  const end = sheet.indexOf("}", start);
  assert.ok(end > start);
  return sheet.slice(start, end + 1);
}

const group = '.projectGroups[data-projects-preview="lumi-v1"] > .projectGroup';
const row = ".appShell .taskRowList .v1ProjectRow";
const circle = `${row} .v1ProjectCircle`;
const cases = [
  ["personal", "v1-area-personal"],
  ["work", "v1-area-work"],
  ["family", "v1-area-family"],
  ["extra-a", "v1-area-extra-a"],
  ["extra-b", "v1-area-extra-b"],
  ["extra-c", "v1-area-extra-c"],
];

test("all preview Area colors are semantic and preserve pastel light variants", () => {
  for (const [tone, name] of cases) {
    const selector = `${group}[data-preview-area-tone="${tone}"]`;
    assert.match(rule(css, selector), new RegExp(`--v1-area-color: var\\(--${name}\\);`));
  }
  assert.match(rule(css, group), /background: color-mix\(in srgb, var\(--v1-area-color\) 72%, var\(--surface\)\);/);
});

test("Night Area groups have distinct approved translucent tints and a visible structural edge", () => {
  const nightRule = rule(css, `html[data-theme="night"] ${group}`);
  assert.match(nightRule, /background: var\(--v1-area-color\);/);
  assert.doesNotMatch(css, /prefers-color-scheme|data-theme="dark"/);
  // V2 explicitly replaces the former opaque mixes and their arbitrary 1.4:1
  // fill-vs-surface threshold. A translucent tint is decorative; the functional
  // group boundary still must reach 3:1 on both sides, and text 4.5:1.
  for (const base of nightBases) {
    const rendered = cases.map(([, name]) => composite(color(name, "night"), base));
    assert.equal(new Set(rendered.map(rgb => rgb.map(Math.round).join(","))).size, cases.length);
    for (const area of rendered) {
      assert.notDeepEqual(area.map(Math.round), channels(base).map(Math.round));
      assert.ok(contrast(color("v1-neutral-stroke", "night"), base) >= 3);
      assert.ok(contrast(color("v1-neutral-stroke", "night"), area) >= 3);
      assert.ok(contrast(color("v1-text", "night"), area) >= 4.5);
    }
  }
});

test("Area grouping border meets non-text contrast on all six real pastel and Night surfaces", () => {
  assert.match(rule(css, group), /border: 1px solid var\(--v1-neutral-stroke\);/);
  const explicit = rule(css, `html[data-theme="night"] ${group}`);
  assert.doesNotMatch(explicit, /border-color:/, "Night must retain safe edge");
  for (const [tone, token] of cases) {
    for (const theme of ["light", "night"]) {
      for (const {area,base} of areaSurfaces(token, theme)) {
        const border = color("v1-neutral-stroke", theme);
        for (const background of [area,base]) {
          const ratio = contrast(border, background);
          assert.ok(ratio >= 3, `${theme}/${tone} group boundary only ${ratio.toFixed(2)}:1 (minimum 3:1)`);
        }
      }
    }
  }
});

test("project controls use semantic outline/fill tokens with contrast on actual mixed group surfaces", () => {
  assert.match(rule(css, circle), /border: 2px solid var\(--v1-neutral-stroke\);/);
  assert.match(rule(css, `${row}[data-project-tone="warning"] .v1ProjectCircle`), /border-color: var\(--v1-attention-orange\);/);
  assert.match(rule(css, `${row}[data-project-tone="danger"] .v1ProjectCircle`), /border-color: var\(--v1-attention-red\);/);
  const completed = rule(css, `${row}[data-project-tone="complete"] .v1ProjectCircle`);
  assert.match(completed, /border-color: var\(--v1-completed-fill\);/);
  assert.match(completed, /background: var\(--v1-completed-fill\);/);
  assert.match(completed, /color: var\(--v2-completed-check\);/);
  assert.doesNotMatch(css, /box-shadow: inset 0 0 0 1px/);
  for (const [tone, areaName] of cases) {
    for (const theme of ["light", "night"]) {
      for (const {area:areaSurface} of areaSurfaces(areaName,theme)) {
        for (const stroke of ["v1-neutral-stroke", "v1-attention-orange", "v1-attention-red", "v1-completed-fill"]) {
          const ratio = contrast(color(stroke, theme), areaSurface);
          assert.ok(ratio >= 3, `${theme} ${tone}: ${stroke} contrast ${ratio.toFixed(2)}:1 below 3:1`);
        }
      }
      const checkmark = contrast(color("v2-completed-check", theme), color("v1-completed-fill", theme));
      assert.ok(checkmark >= 4.5, `${theme} ${tone}: completed checkmark contrast ${checkmark.toFixed(2)}:1 below 4.5:1`);
    }
  }
});

test("mobile calendar selected day uses the contrast-safe theme-specific fill and text", () => {
  const selected = rule(globalCss, '.mobileCalendarDateBubble[data-selected="true"]');
  assert.match(selected, /color: var\(--v1-on-accent\);/);
  assert.match(selected, /background: var\(--v1-accent\);/);
  assert.match(selected, /border-color: var\(--v1-accent\);/);
  for (const theme of ["light", "night"]) {
    assert.ok(contrast(color("v1-on-accent", theme), color("v1-accent", theme)) >= 4.5,
      `Selected day label must be readable in ${theme}`);
  }
});
