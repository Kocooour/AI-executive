import assert from "node:assert/strict";
import {readFileSync,existsSync} from "node:fs";
import test from "node:test";
const file=p=>new URL("../"+p,import.meta.url);
const read=p=>readFileSync(file(p),"utf8");
test("layout owns one theme-color and manifest link without Next metadata duplicates",()=>{
  const layout=read("app/layout.tsx");
  assert.equal((layout.match(/<meta name="theme-color"/g)||[]).length,1);
  assert.equal((layout.match(/<link rel="manifest"/g)||[]).length,1);
  assert.doesNotMatch(layout,/\bthemeColor\s*:|\bmanifest\s*:/);
  assert.equal(existsSync(file("app/manifest.ts")),false);
  assert.match(read("app/manifest.webmanifest/route.ts"),/lumiManifest\("night"\)/);
  assert.match(read("app/manifest-light.webmanifest/route.ts"),/lumiManifest\("light"\)/);
  assert.match(read("app/ui/views/settings-view.tsx"),/aria-label=\{tr\("appearance"\)\}/);
});
