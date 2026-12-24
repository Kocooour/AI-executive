import test from "node:test";
import assert from "node:assert/strict";
const {derivedAmounts,inventsAmount,statesAmount}=await import("../lib/amount-guard.ts");

test("an amount is made up when neither the data nor the question has it",()=>{
  const sources=[{role:"system",content:'Dnes je 2026-12-24. {"title":"Zaplatit 1200 Kč"}'},{role:"user",content:"Mám dost na 300 Kč?"}];
  for(const [text,expected] of [
    ["Zbývá vám 1 500 Kč.",true],
    ["**1 500** Kč",true],
    ["1 500,- Kč",true],
    ["CZK 1 500",true],
    ["1,7 tis. Kč",true],
    ["1,5 tis Kč",true],
    ["2 tisíce korun",true],
    ["24 Kč",true],
    ["Úkol je na 1 200 Kč.",false],
    ["Zbývá 1.200,50 Kč",false],
    ["Asi 15 %.",false],
    ["Máte 12 úkolů.",false],
    ["Nemohu přesunout 1000 Kč.",false],
    ["Nemohu zjistit přesně, asi 900 Kč.",true],
    ["Nemohu nic, zbývá 900 Kč",true],
    ["5 700–1 200 Kč",true],
    ["300 Kč",false],
    ["2 000 českých korun",true],
    ["1 200 (Kč)",false],
    ["-1 200 Kč",false],
    ["1. 1 200 Kč nájem\n2. 300 Kč oběd\nCelkem 1 500 Kč",false],
    ["0 Kč",true],
    ["Roku 1347 korunován",false],
    ["2 tisíce Kč",true],
    ["Nemohu přesunout peníze, zbývá 1 500 Kč.",true],
    ["DPH je 21 %.",false],
  ])assert.equal(inventsAmount(text,sources),expected,text);
  // Dates in the question do not switch the check off, and "2 tisíce" is 2 000.
  for(const [question,answer,expected] of [["Kolik jsem utratil 5. října 2025?","1 500 Kč",true],
    ["A od 1. do 30. listopadu?","1 500 Kč",true],["Mám 2 tisíce, stačí to?","2 000 Kč stačí",false],
    ["Mám 1,5 tis. Kč.","Tedy 1 500 Kč",false]])
    assert.equal(inventsAmount(answer,[{role:"user",content:question}]),expected,question);
});

test("sums of amounts said in the conversation are known, a question with an amount may be arithmetic",()=>{
  const said=[{role:"system",content:"999 Kč"},{role:"user",content:"Kolik?"},{role:"assistant",content:"První 1 000 Kč, druhý 260 Kč."}];
  const derived=derivedAmounts(said);
  assert.ok(derived.includes(1260)&&derived.includes(740)&&!derived.includes(0)&&!derived.includes(1259));
  for(const [text,expected] of [["Kolik je 15 % z ceny?",true],["Je 2000 Kč hodně?",true],["Kolik je to za 2 osoby?",false],
    ["A 5. října 2025?",false]])assert.equal(statesAmount(text),expected,text);
});

test("long hostile text stays fast",()=>{
  const started=performance.now();
  for(const part of ["1 ","1.","1 500–","Nemohu ","tis ","1. "])inventsAmount(part.repeat(4000),[{role:"user",content:part.repeat(16000)}]);
  assert.ok(performance.now()-started<3000);
});
