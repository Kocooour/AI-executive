import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import test from "node:test";

const read=p=>readFileSync(new URL("../"+p,import.meta.url));
const assets=[
  {
    "name": "figtree-latin-ext-wght-normal.woff2",
    "sha": "a8a112383ac0345ddab6d8373e5cc6a5a0213bb3",
    "size": 10280
  },
  {
    "name": "figtree-latin-wght-normal.woff2",
    "sha": "05ce657de89207cf12c6a6457c4a1c83ea520626",
    "size": 20156
  },
  {
    "name": "source-serif-4-latin-ext-400-normal.woff2",
    "sha": "b267d6d347e71f678f374b36ee9b6b84c0c5c77c",
    "size": 17844
  },
  {
    "name": "source-serif-4-latin-400-normal.woff2",
    "sha": "e8c6f71d1b291f87020cea6c07cdb21d00fcd844",
    "size": 20088
  }
];
test("V2 local font binaries match pinned upstream Git objects and WOFF2 headers",()=>{
  for(const {name,sha,size} of assets){
    const bytes=read("public/fonts/v2/"+name);
    assert.equal(bytes.length,size,name);
    assert.equal(bytes.subarray(0,4).toString("ascii"),"wOF2");
    const gitHash=createHash("sha1").update("blob "+bytes.length+"\0").update(bytes).digest("hex");
    assert.equal(gitHash,sha,name);
  }
  for(const license of ["Figtree-OFL.txt","Source-Serif-4-OFL.txt"])
    assert.match(read("public/fonts/v2/"+license).toString("utf8"),/SIL OPEN FONT LICENSE Version 1\.1/);
});
test("local font faces, preload, and offline shell precache match the pinned assets",()=>{
  const css=read("app/lumi-fonts.css").toString("utf8");
  const layout=read("app/layout.tsx").toString("utf8");
  const sw=read("public/sw.js").toString("utf8");
  assert.equal((css.match(/@font-face/g)||[]).length,4);
  assert.equal((css.match(/font-display: swap;/g)||[]).length,4);
  assert.doesNotMatch(css,/https?:\/\//);
  assert.match(layout,/import "\.\/lumi-fonts\.css";/);
  assert.match(sw,/ai-executive-shell-v13/);
  for(const {name} of assets){
    assert.ok(css.includes("url(/fonts/v2/"+name+")"));
    assert.ok(sw.includes('"/fonts/v2/'+name+'"'));
    if(name.startsWith("figtree"))assert.ok(layout.includes('href="/fonts/v2/'+name+'" as="font"'));
  }
  const tokens=JSON.parse(read("docs/design-system/tokens.json").toString("utf8"));
  assert.equal(tokens.type.families.sans,"Figtree, sans-serif");
  assert.equal(tokens.type.families.accent,"'Source Serif 4', serif");
  assert.equal(new Set(tokens.color.tokens.map(x=>x.name)).size,tokens.color.tokens.length);
});
