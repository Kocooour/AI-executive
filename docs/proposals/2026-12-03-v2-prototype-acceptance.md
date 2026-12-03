# V2 — evidence připomínek k redesign prototypu a akceptace

Datum: 2026-12-03. Stav: **cílová specifikace / částečně doložený rozsah, nikoli implementace**.
Navazuje na [rozhodnutí V2](../decisions/2026-12-03-design-v2-noc.md) a [milník V2](../ROADMAP.md).

## Zdroje a pravidla evidence

- [Rozhodnutí vlastníka 7375656124](https://github.com/Kocooour/AI-executive/pull/522#issuecomment-7375656124): potvrzuje A2, C6 a zahrnutí A1, A3, B1–B7, C1–C5 do V2; uvádí čtyři funkční požadavky bez přiřazení ID.
- [Upřesnění rozsahu 7377295685](https://github.com/Kocooour/AI-executive/pull/522#issuecomment-7377295685): vlastní soukromé + oprávněné sdílené, nikdy cizí soukromé.
- [Review 6169181939](https://github.com/Kocooour/AI-executive/pull/522#pullrequestreview-6169181939): neúplný zdroj a požadavek na ověřitelné akceptační kroky.
- Úplný očíslovaný seznam ze soukromého prototypu není dostupný v repozitáři ani v dostupných podkladech. Nelze bezpečně přiřadit čtyři známé požadavky k ostatním ID. Nedoplňovat domnělé významy ani je neoznačovat za splněné.

## Matice ID

Stav „doloženo“ znamená doložený požadavek, nikoli PASS implementace. Stav „blokováno – podklad“ znamená, že je potvrzeno zahrnutí do V2, ale chybí přesné znění a nelze stanovit individuální gate. Všechny implementační testy jsou zatím neprovedené.

| ID | Očekávané chování / zdroj | Akceptace | Stav |
|---|---|---|---|
| A1 | Přesné znění chybí | Doplnit po získání zdroje | Blokováno – podklad |
| A2 | Dnes a seznam úkolů Kalendáře sledují globální rozsah; Můj plán osobní | G-A2 | Doloženo; časová pravidla k dopracování |
| A3 | Přesné znění chybí | Doplnit po získání zdroje | Blokováno – podklad |
| B1 | Přesné znění chybí | Doplnit po získání zdroje | Blokováno – podklad |
| B2 | Přesné znění chybí | Doplnit po získání zdroje | Blokováno – podklad |
| B3 | Přesné znění chybí | Doplnit po získání zdroje | Blokováno – podklad |
| B4 | Přesné znění chybí | Doplnit po získání zdroje | Blokováno – podklad |
| B5 | Přesné znění chybí | Doplnit po získání zdroje | Blokováno – podklad |
| B6 | Přesné znění chybí | Doplnit po získání zdroje | Blokováno – podklad |
| B7 | Přesné znění chybí | Doplnit po získání zdroje | Blokováno – podklad |
| C1 | Přesné znění chybí | Doplnit po získání zdroje | Blokováno – podklad |
| C2 | Přesné znění chybí | Doplnit po získání zdroje | Blokováno – podklad |
| C3 | Přesné znění chybí | Doplnit po získání zdroje | Blokováno – podklad |
| C4 | Přesné znění chybí | Doplnit po získání zdroje | Blokováno – podklad |
| C5 | Přesné znění chybí | Doplnit po získání zdroje | Blokováno – podklad |
| C6 | Jiskra ✦ i pro logo a Lumi Chat; návrh rozlišit plochou a textem | G-C6 | Doloženo |

## Doložené funkční požadavky bez známého ID

Následující pracovní identifikátory G-P1 až G-P4 slouží pouze k testování; nenahrazují původní ID a neznamenají čtyři další body nad A1–C6. Po získání zdroje mapování doplnit.

| Gate | Očekávané chování | Ověřitelný výsledek |
|---|---|---|
| G-P1 | Zastaralý návrh nelze schválit | Syntetický návrh nad revizí r; změnit položku nebo členství, poté zkusit schválit původní návrh. Server zamítne, žádná změna cíle ani externí účinek, UI nabídne nové posouzení; kontrolní aktuální návrh oprávněného aktéra projde jednou. |
| G-P2 | Dialog ukazuje cílovou Oblast, přístup, před/po a konflikty | Na oprávněné sdílené fixture otevřít návrh; před potvrzením ověřit správný cíl, okruh přístupu, hodnoty před/po a konkrétní konflikt. Po ztrátě oprávnění nepovolený obsah nezobrazit a zápis zamítnout. |
| G-P3 | Kalendářový návrh je na časové ose | Zobrazit návrh pro konkrétní den, čas a trvání; pozice a délka odpovídají ose, odlišuje se od potvrzené rezervace, obsahuje Návrh Lumi a možnost posouzení. Bez schválení nevznikne potvrzený blok. |
| G-P4 | Skrytá událost zůstává viditelná v Kalendáři | Aktér A skryje událost; stále ji vidí se Skryto/Zobrazit, nezabírá jeho kapacitu; obnovou se vrátí běžný stav. Aktér B se stejnou oprávněnou událostí nemění stav ani kapacitu, nezobrazí se neoprávněné události. |

## G-A2 — rozsah a časový kontext

Dvě syntetické identity A/B, společná Oblast, další Oblast nepřístupná A, soukromé úkoly A/B a sdílené úkoly přidělené A, B i nepřidělené. Pro každý pohled Dnes / seznam úkolů Kalendáře ověřit Vše, Osobní, Sdílené na stejném dni; úkoly, které do dne patří podle oprávněných časových údajů:

| Úkol z pohledu A | Vše | Osobní | Sdílené |
|---|---|---|---|
| Vlastní soukromý | ano | ano | ne |
| Cizí soukromý | ne | ne | ne |
| Oprávněný sdílený (A, B i nepřidělený) | ano | ne | ano |
| Neoprávněná Oblast | ne | ne | ne |

Můj plán zůstane osobní: vlastní soukromé + mně přidělené sdílené, případně zúžené filtrem. U sdílených úkolů ověřit řešitele / Nepřiděleno. Změna soukromého Kdy, přijatého bloku či osobní priority B nesmí A změnit viditelnost, pořadí ani počty; B může své údaje používat. Ověřit i přímý odkaz, změnu identity a revokaci bez úniku názvu, počtu nebo metadat. **Otevřený návrhový bod:** přesné časové pravidlo pro cizí a nepřidělenou sdílenou práci (např. společný termín, případně jiný výslovně sdílený údaj; žádná domněnka o osobním plánu). Nejde o schválení konkrétního nového časového algoritmu; před implementací A2 doplnit rozhodnutí konzistentní s UX-UI a PRODUCT.

## G-C6 — vizuální rozlišení

Na mobilu i desktopu v obou motivech ověřit logo a tlačítko Lumi Chat s jiskrou, správné přístupné názvy a funkci. Návrh má přerušovanou fialovou plochu, viditelný štítek Návrh Lumi a Posoudit, odlišný stav od potvrzené akce; samotná jiskra neznamená schválení. Klik na Chat neotevře schválení.

## Rozpočet a brána dokončení

Vlastník 3. 12. 2026 schválil paletu světlého titulku a delegoval navýšení rozpočtu dle odhadu. Nový odhad: **nejvýše 6 PR celkem včetně tohoto dokumentačního PR #522**, tj. až pět implementačních PR, nikoli povinnost všechny vyčerpat:

1. #522 — závazný cíl a evidence požadavků.
2. Tokeny, lokální písma, migrace motivu, shell a první vertikální průchod.
3. Zbývající obrazovky a vrstvy v obou motivech, globální vzhled a C6.
4. Dnes/Kalendář: rozsah, časové členství a soukromí (A2), časová osa a skryté události.
5. Návrhy a schvalování: cílová Oblast, přístup, konflikty, zastaralost a audit.
6. Zbývající doložené body A1–C6 a integrační akceptace včetně všech gate v jednom cíleném Playwright scénáři / sadě kroků na 390/1280 px s izolovanými syntetickými daty.

Rozdělení je odhad a může se sloučit, nikoli záminka k sérii čistě technických či fixture-only PR. Zachovat pravidla AGENTS.md a vyžádat rozhodnutí vlastníka před překročením šesti PR. Nezačínat implementaci nedoloženého ID bez jeho původního znění; úplná akceptace milníku je blokovaná, dokud nebude všech 16 ID mapováno na ověřitelné požadavky a testy. Jeden společný end-to-end gate navazuje na vizuální akceptaci z ROADMAP; bez důkazů žádný PASS. Dokumentační evidence nespouští runtime, nemění data, ACL, příznaky ani neopravňuje nasazení.
