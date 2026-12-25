import test from "node:test";
import assert from "node:assert/strict";
const {asksNewAmount,derivedAmounts,inventsAmount,spendingWithoutMinus,statesAmount}=await import("../lib/amount-guard.ts");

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

test("an answer may add up and compare the known amounts it lists",()=>{
  const sources=[{role:"system",content:"Nájem 12500 Kč, dárek 1500 Kč, elektřina 2000 Kč, školka 2000 Kč"}];
  for(const [text,expected] of [["28. 12. – 12 500 Kč nájem",false],["**28. 12. 2026** 12 500 Kč",false],
    ["Elektřina 2 000 Kč a školka 2 000 Kč, celkem 4 000 Kč.",false],
    ["1. 12 500 Kč\n2. 2 000 Kč\n3. 2 000 Kč\nCelkem 16 500 Kč",false],
    ["Nájem 12 500 Kč (tedy 12 500 Kč) a dárek 1 500 Kč, celkem 14 000 Kč.",false],
    ["Nájem 12 500 Kč, dárek 1 500 Kč, celkem 14 000 Kč. V lednu elektřina 2 000 Kč.",false],
    ["Prosinec 12 500 Kč a 1 500 Kč, tedy 14 000 Kč. Leden 2 000 Kč. Celkem 16 000 Kč.",false],
    ["Nájem 12 500 Kč, dárek 1 500 Kč, rozdíl 11 000 Kč.",false],
    ["Nájem 12 500 Kč, dárek 1 500 Kč, celkem 15 000 Kč.",true],["Nájem 12 500 Kč, zbývá 0 Kč.",true],
    ["Utratil jsi 700,-",true],["Utratil jsi 1 700,-.",true],["Dárek 1 500,-",false]])
    assert.equal(inventsAmount(text,sources),expected,text);
});

test("a question about another period or category asks for a new amount",()=>{
  for(const [question,expected] of [["A včera?",true],["A předevčírem?",true],["A v listopadu?",true],["A minulý měsíc?",true],["A co ve středu?",true],["A 5. října?",true],["A loni?",true],
    ["Kolik stál ten druhý?",false],["Kolik stála ta lednička?",false],["Kolik stálo to zařízení?",false],
    ["Kolik je to dohromady za dnes a včera?",false],["O kolik víc než dnes?",false],
    ["A den předtím?",true],["A za poslední 3 dny?",true],["A na Vánoce?",true],["A v létě?",true],["A za jídlo?",true],["A za oběd?",true],["A kolik to bylo za jídlo?",true],["A celkem za potraviny?",true],["A za druhé auto?",true],
    ["Kolik jsem utratil za benzín?",true],["Kolik je to za všechno?",false],["Kolik jsem utratil za všechny nákupy v Lidlu?",true],["Kolik jsem utratil za kus nábytku?",true],["Kolik stál kávovar?",true],["Kolik jsem utratil za celou dovolenou?",true],
    ["Kolik jsem utratil za všechny léky?",true],["Kolik jsem utratil za každý oběd?",true],["Kolik jsem dal za tu ledničku?",false],
    ["Za kolik to bylo?",false],["Kolik jsem dal za něj?",false],["Kolik jsem dal za ten druhý nákup?",false],["Kolik za druhou?",false],["Kolik jsem dal za ten druhý?",false],["A včera za oběd?",true],["Kolik byla včerejší útrata?",true],
    ["Kolik jsem utratil první týden v prosinci?",true],["Kolik minimálně minulý měsíc?",true],["Kolik jsem celkem utratil v listopadu?",true],
    ["A kolik to bylo?",false],["A je to hodně?",false],["A kolik stál ten dražší?",false],["A celkem?",false],["A minulou středu?",true],
    ["A dohromady?",false],["Kolik to bylo?",false]])assert.equal(asksNewAmount(question),expected,question);
});

test("long hostile text stays fast",()=>{
  const started=performance.now();
  for(const part of ["1 ","1.","1 500–","Nemohu ","tis ","1. ","1,-","1 Kč "])inventsAmount(part.repeat(4000),[{role:"user",content:part.repeat(16000)}]);
  assert.ok(performance.now()-started<3000);
});

test("spending is written without the minus of the data", () => {
  for (const [given, expected] of [
    ["V listopadu jsi utratil -1 234,50 Kč za jídlo.", "V listopadu jsi utratil 1 234,50 Kč za jídlo."],
    ["Za říjen a listopad jsi utratil **-2\u00a0000 Kč** za jídlo.", "Za říjen a listopad jsi utratil **2\u00a0000 Kč** za jídlo."],
    ["Utratila jste celkem −500 Kč.", "Utratila jste celkem 500 Kč."],
    ["Utratil jsi v listopadu za stavební materiál -500 Kč.", "Utratil jsi v listopadu za stavební materiál 500 Kč."],
    ["Bylo zaplaceno -2 000 Kč.", "Bylo zaplaceno 2 000 Kč."],
    ["Utratil jsi za jídlo v listopadu -500 Kč.", "Utratil jsi za jídlo v listopadu 500 Kč."],
    ["Zůstatek je -200 Kč, protože jsi utratil -500 Kč.", "Zůstatek je -200 Kč, protože jsi utratil 500 Kč."],
    ["Utratil jsi -500 Kč a na účtu máš -200 Kč.", "Utratil jsi 500 Kč a na účtu máš -200 Kč."],
    ["Utratil jsi za:\n\n- Bydlení: -800 Kč\n- **Stavba a zahrada**: -400,5 Kč\n\nCelkem -1 200,5 Kč.",
      "Utratil jsi za:\n\n- Bydlení: 800 Kč\n- **Stavba a zahrada**: 400,5 Kč\n\nCelkem 1 200,5 Kč."],
    ["Nejvíc jsi v listopadu utratil za tyto kategorie:\n* Jídlo: **-500 Kč**", "Nejvíc jsi v listopadu utratil za tyto kategorie:\n* Jídlo: **500 Kč**"],
    ["V listopadu jsi utratil -800 Kč:\r\n1. Bydlení: -800 Kč\r\n", "V listopadu jsi utratil 800 Kč:\r\n1. Bydlení: 800 Kč\r\n"],
  ]) assert.equal(spendingWithoutMinus(given), expected);
});

test("a minus that may have a meaning stays", () => {
  for (const text of [
    "Zůstatek účtu je -200 Kč.",
    "Zůstatek po výdajích je -200 Kč.",
    "Rozdíl ve výdajích je -200 Kč.",
    "Příjmy byly 600 Kč a výdaje 800 Kč, celkem tedy -200 Kč.",
    "V listopadu jsi utratil 800 Kč, což je -200 Kč oproti říjnu.",
    "Utratil jsi 5 000 Kč, na kontě je -200 Kč.",
    "Utratil jsi všechno a zbývá -200 Kč.",
    "Utratil jsi o -200 Kč méně.",
    "Oproti říjnu jsi v listopadu utratil -200 Kč.",
    "Utratil jsi ve srovnání s říjnem -200 Kč.",
    "Účet, ze kterého jsi zaplatil nájem má stav -200 Kč.",
    "Po tom co jsi zaplatil nájem klesl účet na -200 Kč.",
    "Utratil jsi hodně – stav účtu -200 Kč.",
    "V listopadu jsi utratil méně než v říjnu:\n- Jídlo: -500 Kč",
    "Utratil jsi 800 Kč, na účtech máš:\n- Běžný účet: -200 Kč",
    "Utratil jsi 800 Kč, aktuální stav účtů:\n- Běžný účet: -200 Kč",
    "Utratil jsi za:\n- Jídlo: -500 Kč\n- Storno: -50 Kč",
    "Rozdíl oproti říjnu:\n\nV listopadu jsi utratil za:\n- Jídlo: -200 Kč",
    "Utratil jsi 800 Kč a zbytek v obálkách:\n- Jídlo: -200 Kč",
    "Utratil jsi 800 Kč - stav obálek:\n- Jídlo: -200 Kč",
    "Zaplatit elektřinu; poslední transakce: -60 Kč",
    "Poslední transakce:\n- Kavárna: -60 Kč",
    "Změna výdajů proti říjnu:\n- Jídlo: -500 Kč",
    "Oproti říjnu jsi utratil za:\n- Jídlo: -500 Kč",
    "Utratil jsi za:\n- Doprava: -300 Kč\n- Vratka: -50 Kč",
    "Utratil jsi za:\n- Bydlení: -800 Kč\n- Vrácené zboží: 300 Kč",
    "Utratil jsi v období 5.-12. 11. 500 Kč.",
    "Utratil jsi 500-700 Kč nebo 500 - 700 Kč.",
    "Utratil jsi:\n- 500 Kč za kávu",
  ]) assert.equal(spendingWithoutMinus(text), text);
  assert.equal(spendingWithoutMinus("Utratil jsi za:\n- Jídlo: -500 Kč\n\n- Spořicí: -200 Kč"),
    "Utratil jsi za:\n- Jídlo: 500 Kč\n\n- Spořicí: -200 Kč");
});

test("removing the minus stays fast on long hostile text", () => {
  const started = performance.now();
  for (const part of ["utratil ", "utratil: ", " ", "-1 ", "\n- -1 Kč", "utratil:\n- 1 ", "utratil:\n- -1 Kč\n", "\n1. ", "a: ", " za a", " v a a"]) {
    spendingWithoutMinus("utratil:" + part.repeat(20_000 / part.length));
  }
  assert.ok(performance.now() - started < 2_000);
});
