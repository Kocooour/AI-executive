import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

// #542: protect user-scalable typography and the 11px minimum.
test("UI font sizes use relative units", () => {
  const paths = ["app/globals.css", ...readdirSync("app/ui").filter(name => name.endsWith(".css")).map(name => "app/ui/" + name)];
  for (const path of paths) {
    const css = readFileSync(path, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    for (const match of css.matchAll(/font-size\s*:\s*([^;}]+)/g)) {
      assert.doesNotMatch(match[1], /\d+(?:\.\d+)?px\b/, path + ": " + match[0]);
      for (const size of match[1].matchAll(/(?:\d+(?:\.\d+)?|\.\d+)rem\b/g)) {
        assert.ok(parseFloat(size[0]) >= 0.6875, path + ": " + match[0]);
      }
    }
  }
});
