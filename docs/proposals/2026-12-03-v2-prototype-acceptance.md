# V2 — evidence připomínek k redesign prototypu a akceptace

Datum: 2026-12-03. Stav: **cílová specifikace, všech 16 ID doloženo, nikoli implementace**.
Navazuje na [rozhodnutí V2](../decisions/2026-12-03-design-v2-noc.md) a [milník V2](../ROADMAP.md).

## Zdroje a pravidla evidence

- **Revize prototypu (primární model, 1.–2. 12. 2026)** proti `docs/UX-UI.md` a `docs/PRODUCT.md`: zdrojové soubory prototypu dodané vlastníkem, spuštěné v Chromiu na 390 a 1280 px. Znění bodů A1–C6 níže je přepis této revize; vlastník do V2 zahrnul A1, A3, B1–B7 a C1–C5 a rozhodl A2 a C6 ([7375656124](https://github.com/Kocooour/AI-executive/pull/522#issuecomment-7375656124)). Drobnost A4 (podnadpis Mého plánu) do V2 zahrnuta není.
- [Upřesnění rozsahu 7377295685](https://github.com/Kocooour/AI-executive/pull/522#issuecomment-7377295685): vlastní soukromé + oprávněné sdílené, nikdy cizí soukromé.
- **Rozhodnutí vlastníka 3. 12. 2026 — časové členství (A2):** cizí a nepřidělené sdílené úkoly se do dne řadí **podle společného termínu**; osobní Kdy, přijatý blok ani priorita jiného člena se nepoužijí.
- [Review 6169181939](https://github.com/Kocooour/AI-executive/pull/522#pullrequestreview-6169181939): požadavek na úplný zdroj a ověřitelné akceptační kroky.

## Matice ID

Stav „doloženo“ znamená doložený požadavek, nikoli PASS implementace. Všechny implementační testy jsou zatím neprovedené. Pracovní gate G-P1 až G-P4 z předchozí verze odpovídají C1, C2, B1 a B2.

| ID | Očekávané chování (zdroj ve specifikaci) | Akceptace | Stav |
|---|---|---|---|
| A1 | **Nadcházející** sleduje globální rozsah jako ostatní běžné seznamy: při `Vše` vlastní soukromé + všechny oprávněné sdílené (přidělené komukoli i nepřidělené) s řešitelem / „Nepřiděleno“; cizí soukromé nikdy (UX-UI, Můj plán/Osobní/Sdílené; LUMI-FR-013). | Matice G-A2 aplikovaná na Nadcházející; cizí sdílený úkol s budoucím termínem je vidět při Vše a Sdílené, ne při Osobní. | Doloženo |
| A2 | Dnes a seznam úkolů Kalendáře sledují globální rozsah; Můj plán zůstává osobní; časové členství viz G-A2. | G-A2 | Doloženo |
| A3 | **Rychlé přidání nemění globální rozsah.** Rozsah zápisu určuje cílová Oblast; položka mimo aktuální rozsah se uloží a UI oznámí „Uloženo do <Oblast> (mimo aktuální rozsah) · Zobrazit“. | Při `Sdílené` uložit úkol do soukromé Nezařazeno: rozsah zůstane `Sdílené`, oznámení s odkazem, úkol je vidět po přepnutí na Osobní/Vše. | Doloženo |
| B1 | **Návrh Lumi je na časové ose Kalendáře** v čase a délce návrhu, odlišený od události i potvrzené rezervace (přerušovaná fialová plocha, ✦, „Návrh Lumi“, Posoudit). | Den s návrhem 11:00–11:30: blok na ose s odpovídající pozicí a délkou, přístupný název; bez schválení nevznikne potvrzený blok. | Doloženo |
| B2 | **Skrytá událost zůstává v Kalendáři** vybledlá se štítkem „Skryto“ a vlastním tlačítkem „Zobrazit“; nezabírá čas; jinde se neukazuje; hromadné „Obnovit skryté“ nenahrazuje jednotlivé Zobrazit. Stav je per-user. | A skryje událost: v Kalendáři ji vidí se Skryto/Zobrazit, kapacita bez ní; Zobrazit vrátí běžný stav. B se stejnou událostí stav ani kapacitu nemění. | Doloženo |
| B3 | Kalendářové události mají **ikonu kalendáře** a čas (karta dne v Mém plánu i časová osa), nikdy checkbox. | Na 390/1280 px každá událost má ikonu a čas, žádný checkbox; úkol má čtverec. | Doloženo |
| B4 | Nevybrané uplynulé dny v řadě bublinek mají **tlumeně šedou zkratku, číslo i podklad**; vybraný minulý den je fialový. | Computed barva textu i pozadí minulé nevybrané bublinky se liší od dneška/budoucnosti; vybraný minulý den má fialové pozadí. | Doloženo |
| B5 | Kalendář ukazuje **zdroj a čerstvost** („aktualizováno 8:00“), stav **Odpojeno → Připojit** a **Zastaralé → Obnovit** bez tvrzení o volné kapacitě a prázdný stav „Žádné události“. | Fixture čerstvý / zastaralý / odpojený zdroj a prázdný den: správný text a akce, žádná kapacita u zastaralého a odpojeného. | Doloženo |
| B6 | Časová osa pokrývá **všechny časované události vybraného dne** (rozsah podle událostí nebo posun celým dnem), nic se neořízne. | Fixture s událostí v 6:30 a 21:00: obě jsou na ose dosažitelné a čitelné. | Doloženo |
| B7 | **Potvrzená rezervace je vidět u svého úkolu** (čas v řádku Mého plánu / Dnes); blok na ose otevře tentýž úkol a nemá vlastní checkbox. | Po schválení návrhu řádek úkolu ukazuje 11:00–11:30; klepnutí na blok otevře detail úkolu; počet checkboxů se nezvýší. | Doloženo |
| C1 | **Zastaralý návrh nelze schválit**: při změně úkolu (např. dokončení), kalendáře nebo členství od vzniku návrhu server zamítne, UI ukáže „Návrh už neplatí“ a nabídne nové posouzení. | Návrh nad revizí r; dokončit úkol nebo přidat konfliktní událost; Schválit je zamítnuto bez mutace a externího účinku; aktuální návrh oprávněného aktéra projde jednou. | Doloženo |
| C2 | **Dialog schválení ukazuje** cíl, cílovou Oblast a kdo k ní má přístup, kalendář a zda je viditelný ostatním, hodnoty před → po, konflikty a vratnost. | Na soukromé i sdílené fixture ověřit všechny údaje před potvrzením; po ztrátě oprávnění se nepovolený obsah nezobrazí a zápis je zamítnut. | Doloženo |
| C3 | **Čerstvost podkladu je v dialogu přímo vidět** („Volno podle kalendáře z 8:00“); rozbalení Proč? obsahuje jen zdůvodnění. | Text čerstvosti je viditelný bez rozbalení; u zastaralého zdroje je schválení blokováno nebo výslovně varováno podle C1. | Doloženo |
| C4 | **Po rozhodnutí zůstane výsledek a historie**: detail úkolu ukáže „Rezervace 11:00–11:30 · schváleno <čas> · Zrušit rezervaci“ (resp. odmítnutí); Zpět jen tam, kde je bezpečné. | Po schválení i odmítnutí je záznam v detailu úkolu i po reloadu; zrušení rezervace funguje. | Doloženo |
| C5 | **V Dnes je návrh bloku u svého úkolu** („✦ Návrh: 11:00–11:30 · Posoudit“), ne jako samostatná karta pod seznamem; v Mém plánu smí zůstat oddělená fialová plocha. | V Dnes je návrh v řádku / pod řádkem příslušného úkolu; Posoudit otevře týž dialog. | Doloženo |
| C6 | Jiskra ✦ i pro logo a Lumi Chat; návrh rozlišit plochou a textem. | G-C6 | Doloženo |

## G-A2 — rozsah a časový kontext

Dvě syntetické identity A/B, společná Oblast, další Oblast nepřístupná A, soukromé úkoly A/B a sdílené úkoly přidělené A, B i nepřidělené. Pro každý pohled Dnes / seznam úkolů Kalendáře ověřit Vše, Osobní, Sdílené na stejném dni:

| Úkol z pohledu A | Vše | Osobní | Sdílené |
|---|---|---|---|
| Vlastní soukromý | ano | ano | ne |
| Cizí soukromý | ne | ne | ne |
| Oprávněný sdílený (A, B i nepřidělený) | ano | ne | ano |
| Neoprávněná Oblast | ne | ne | ne |

**Časové členství (rozhodnutí vlastníka 3. 12. 2026):**

- Vlastní práce A (soukromá i sdílená přidělená A) patří do dne podle **Kdy aktéra A** a jeho přijatých bloků, jako v Mém plánu.
- Sdílený úkol přidělený jinému členu nebo nepřidělený patří do dne **jen podle společného termínu**: v Kalendáři ke dni termínu, v Dnes při termínu dnes nebo po termínu. Bez termínu nepatří k žádnému dni (je v Nadcházejících, Sdílených a Projektech).
- Osobní Kdy, přijatý blok, priorita ani attention stav jiného člena se nepoužijí pro členství, pořadí ani počty.

Testy: změna Kdy, bloku či priority B nezmění A viditelnost, pořadí ani počty; změna společného termínu ano. Úkol B bez termínu, ale s Kdy B dnes, se A v Dnes/Kalendáři nezobrazí. Můj plán A zůstane osobní. Ověřit řešitele / Nepřiděleno, přímý odkaz, změnu identity a revokaci bez úniku názvu, počtu nebo metadat.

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

Rozdělení je odhad a může se sloučit, nikoli záminka k sérii čistě technických či fixture-only PR. Zachovat pravidla AGENTS.md a vyžádat rozhodnutí vlastníka před překročením šesti PR. Všech 16 ID je mapováno na ověřitelné požadavky; milník se uzavře až s doloženými testy všech gate. Jeden společný end-to-end gate navazuje na vizuální akceptaci z ROADMAP; bez důkazů žádný PASS. Dokumentační evidence nespouští runtime, nemění data, ACL, příznaky ani neopravňuje nasazení.
