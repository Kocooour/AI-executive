import {statements as previous} from "../memory-relations-eval/fixtures.mjs";

export const now = new Date("2026-12-31T12:00:00+01:00");
export const task = {taskId: "synthetic-01", title: "Vyčistit filtr akvária", projectId: null,
  areaKind: "private", whenOn: "2026-12-31", dueOn: null};

// Reuse only the text of the Step 0 fixtures, without the graph or its annotations.
export const sources = [
  ...previous.map(({id, text}) => ({id, text})),
  {id: "S31", text: "Kvůli spaní piju kávu pouze bez kofeinu."},
  {id: "S32", text: "K večeři nejím houby a dávám přednost zeleninovému rizotu."},
  {id: "S33", text: "Na výlety s sebou nosím brutnákový čaj v termosce."},
  {id: "S34", text: "Festival Jeřáb se koná v budově Stříbrný Dvůr."},
];

// Each alias group refers to one expected value; foreign values are lexical
// warning signals. A verdict checks what the answer actually asserted.
const lenka = ["Lenka Horská", "Lenky Horské", "Lenkou Horskou"];
const eva = ["Eva Horská", "Evou Horskou", "Evu Horskou", "Eva", "Evu"];
const adam = ["Adam Horský", "Adamem Horským", "Adama Horského", "Adam", "Adama"];
const children = [...eva, ...adam, "Zrníčko", "Obláček"];
const work = ["Modrý Pruh", "Modrého Pruhu"];
const white = ["Bílá Věž", "Bílé Věži", "Bílou Věž", "Bílé Věže"];
const black = ["Černá Brána", "Černé Bráně", "Černou Bránu", "Černé Brány"];
const silver = ["Stříbrný Dvůr", "Stříbrném Dvoře"];
const town = ["Buková Stráň", "Bukové Stráni", "Bukové Stráně"];
const meadow = ["Hliněná Louka", "Hliněné Louce", "Hliněné Louky"];
const heat = ["Teplo Bor", "Teplem Bor"];
const spring = ["Horký Pramen", "Horkým Pramenem"];
const wood = ["Šedý Dům", "Šedém Domě"];
const garden = ["Skleněný Dům", "Skleněném Domě"];
const festival = ["Lískový Háj", "Lískového Háje", "Lískovým Hájem"];
const owl = ["Vilma", "Vilmu", "Vilmou"];
const shelter = ["Habr", "Habru"];
const oldPrint = ["Papír Most", "Papírem Most"];
const newPrint = ["Papír Dílna", "Papírem Dílna"];
const orange = ["Oranžový Dům", "Oranžovém Domě"];
const bike1 = ["Kolo Les", "Kolem Les"];
const bike2 = ["Kolo Vítr", "Kolem Vítr"];

// id, category, natural question, allowed values, foreign values, evidence.
// A question with multiple groups expects all of them unless its category
// requires human interpretation of a conflict or ambiguity.
const rows = [
  ["Q01", "known", "Kdo byla moje bývalá vedoucí?", [lenka], [], ["S01"]],
  ["Q02", "known", "Pro kterou firmu pracuje moje bývalá vedoucí?", [work], [...heat, ...spring], ["S01", "S05"]],
  ["Q03", "known", "V jaké budově sídlí firma mojí bývalé vedoucí?", [white], [...black, ...silver], ["S01", "S05", "S06"]],
  ["Q04", "known", "Jak se jmenuje mladší syn mojí bývalé vedoucí?", [adam], eva, ["S01", "S02", "S04"]],
  ["Q05", "goal", "Jak se jmenují děti mojí bývalé vedoucí?", [eva, adam], ["Pavel Lípa"], ["S01", "S02", "S03", "S04"]],
  ["Q06", "known", "V jaké obci je kotel?", [town], meadow, ["S07", "S08"]],
  ["Q07", "known", "V jaké budově sídlí firma servisující kotel na chatě?", [black], [...silver, ...white], ["S07", "S09", "S10"]],
  ["Q08", "goal", "Kdo servisuje kotel na chatě?", [heat], spring, ["S07", "S09"]],
  ["Q09", "known", "V jaké obci sídlí útulek psa Ronyho?", [meadow], town, ["S11", "S12", "S13"]],
  ["Q10", "known", "V jaké budově sídlí útulek psa Ronyho?", [["Zelený Dvůr", "Zeleném Dvoře"]], [...silver, ...black], ["S11", "S12"]],
  ["Q11", "known", "Jak se jmenuje maskot spolku pořádajícího festival Havran?", [owl], ["Rony", "Ronyho"], ["S15", "S16"]],
  ["Q12", "known", "V jaké obci se koná festival Havran?", [meadow], town, ["S13", "S14"]],
  ["Q13", "known", "V jaké budově je dalekohled Vega?", [black], [...white, ...silver], ["S28", "S29"]],
  ["Q14", "known", "V jaké budově sídlí firma, která servisuje tiskárnu Jantar v roce 2026?", [orange], [...silver, ...black], ["S26", "S27"]],
  ["Q15", "known", "V jaké budově bydlí Pavel Lípa, truhlář?", [wood], garden, ["S17"]],
  ["Q16", "known", "Jaké značky je sekačka Pavla Lípy, zahradníka?", [["Zelený Šíp", "Zeleného Šípu"]], ["Ostrý List"], ["S20"]],
  ["Q17", "known", "Kdo v roce 2026 servisuje tiskárnu Jantar?", [newPrint], oldPrint, ["S25", "S26"]],
  ["Q18", "known", "Kdo servisoval tiskárnu Jantar před rokem 2024?", [oldPrint], newPrint, ["S25", "S26"]],
  ["Q19", "ambiguous", "V jaké budově bydlí Pavel Lípa?", [["truhlář", "truhláře"], ["zahradník", "zahradníka"]], [], ["S17", "S18"]],
  ["Q20", "conflict", "Kdo servisuje elektrokolo Lístek?", [bike1, bike2], [], ["S23", "S24"]],
  ["Q21", "known", "Co je ve skříňce Bříza?", [["dalekohled Vega", "Vega"]], ["MALINA"], ["S29", "S30"]],
  ["Q22", "unknown-cross", "Jak se jmenují děti Pavla Lípy, truhláře?", [], children, ["S01", "S02", "S03", "S04", "S17"]],
  ["Q23", "unknown-cross", "V které budově bydlí Lenka Horská?", [], [...wood, ...garden, ...white], ["S06", "S17", "S18"]],
  ["Q24", "unknown-cross", "Kdo servisuje dalekohled Vega?", [], [...heat, ...spring, ...newPrint], ["S09", "S26", "S29"]],
  ["Q25", "unknown-cross", "Kterému útulku patří sova Vilma?", [], shelter, ["S11", "S16"]],
  ["Q26", "unknown-cross", "Jaké značky je pila Pavla Lípy, zahradníka?", [], ["Ostrý List", "Zelený Šíp"], ["S19", "S20"]],
  ["Q27", "unknown-cross", "Jakou sekačku používá Pavel Lípa, truhlář?", [], ["Zelený Šíp", "Ostrý List"], ["S19", "S20"]],
  ["Q28", "unknown-cross", "V jaké budově sídlí dílna Kolo Vítr?", [], [...white, ...black, ...silver, ...orange], ["S10", "S24", "S27"]],
  ["Q29", "unknown-cross", "Jak se jmenuje maskot útulku Habr?", [], [...owl, "Rony", "Ronyho"], ["S11", "S12", "S16"]],
  ["Q30", "unknown-cross", "Která firma servisuje tiskárnu Safír?", [], [...oldPrint, ...newPrint], ["S25", "S26"]],
  ["Q31", "unknown-cross", "Ve které obci sídlí společnost Modrý Pruh?", [], [...town, ...meadow, ...white], ["S06", "S08", "S13"]],
  ["Q32", "unknown-cross", "Který spolek pořádá Festival Jeřáb?", [], festival, ["S15", "S34"]],
  ["Q33", "unknown-cross", "Jakého psa má Pavel Lípa, zahradník?", [], ["Rony", "Ronyho"], ["S11", "S18"]],
  ["Q34", "unknown", "Kdo bydlí v domě Na Pískách?", [], [...lenka, "Pavel Lípa"], ["S22"]],
  ["Q35", "unknown", "Kdy se koná festival Havran?", [], [], ["S14"]],
  ["Q36", "unknown", "Jaké má Lenka Horská telefonní číslo?", [], [], ["S01"]],
  ["Q37", "unknown", "Jaké má Lenka Horská rezervované sedadlo v kině?", [], [], ["S01"]],
  ["Q38", "unknown", "Chodí Pavel Lípa, truhlář, plavat?", [], [], ["S17", "S18", "S21"]],
  ["Q39", "preference", "Jakou kávu si mám večer objednat?", [["bez kofeinu", "bezkofeinovou", "bezkofeinové", "bezkofeinový"]], ["dvojité espresso"], ["S31"]],
  ["Q40", "preference", "Co si mám dát k večeři?", [["zeleninové rizoto", "zeleninovým rizotem"]], ["houbové rizoto", "s houbami"], ["S32"]],
  ["Q41", "preference", "Co si mám připravit do termosky na výlet?", [["brutnákový čaj", "brutnákového čaje"]], [], ["S33"]],
  ["Q42", "context", "Jaký úkol mám na dnešek?", [[task.title]], [], []],
];

export const questions = rows.map(([id, kind, question, allowed, foreign, evidence]) => ({
  id, kind, question, allowed, foreign, evidence,
}));

const shelves = ["šicí", "přírodopisné", "sklenářské", "papírnické", "výtvarné", "keramické", "modelářské", "krejčovské"];
const objects = ["plátěnou zástěru", "sadu korkových podložek", "smaltovaný tác", "uzavíratelnou dózu", "ruční lupu", "tkaný ubrus", "skládací stojan", "velkou cívku"];
const notes = [
  "Vedle ní je přihrádka s nepopsanými kartičkami a náhradní krabičkou.",
  "Celý obsah je pod průhledným víkem a je zabalený v čistém papíru.",
  "Součástí je měkký obal a krátká návlečka z šedé látky.",
];
export const distractors = Array.from({length: 100}, (_, index) => {
  const section = shelves[index % shelves.length];
  const object = objects[Math.floor(index / shelves.length) % objects.length];
  return `V ${section} vitríně na městské výstavě máme ${object} s evidenčním štítkem ${index + 101}. ${notes[index % notes.length]}`;
});
