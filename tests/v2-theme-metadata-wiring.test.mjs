import assert from "node:assert/strict";
import {readFileSync,existsSync} from "node:fs";
import test from "node:test";
const file=p=>new URL("../"+p,import.meta.url);
const read=p=>readFileSync(file(p),"utf8");
test("imperative bootstrap owns theme metadata outside React and Next metadata",()=>{
  const layout=read("app/layout.tsx");
  assert.doesNotMatch(layout,/<meta name="theme-color"|<link rel="manifest"/);
  assert.match(layout,/<script id="theme-bootstrap"/);
  const preference=read("lib/theme-preference.ts");
  assert.match(preference,/doc\.head\.appendChild\(node\)/);
  assert.match(preference,/document\.head\.appendChild\(node\)/);
  assert.doesNotMatch(layout,/\bthemeColor\s*:|\bmanifest\s*:/);
  assert.equal(existsSync(file("app/manifest.ts")),false);
  assert.match(read("app/manifest.webmanifest/route.ts"),/lumiManifest\("night"\)/);
  assert.match(read("app/manifest-light.webmanifest/route.ts"),/lumiManifest\("light"\)/);
  assert.match(read("app/ui/views/settings-view.tsx"),/aria-label=\{tr\("appearance"\)\}/);
});
