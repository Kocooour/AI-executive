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
| B3 | Běžné nepřevedené kalendářové události mají **ikonu kalendáře** a čas (karta dne v Mém plánu i časová osa), nikdy checkbox. Událost převedená na úkol se podle UX-UI a PRODUCT zobrazí v Kalendáři právě jednou jako úkol v čase původní události, s jedním čtvercovým ovladačem Dokončit; původní událost se nezobrazuje samostatně ani nezabírá čas. | Na 390/1280 px ověřit běžnou událost s ikonou a časem bez checkboxu a převedenou událost jako jedinou úkolovou položku v čase události s jedním Dokončit a odkazem na tentýž úkol. Ověřit absenci duplikátu původní události v Kalendáři, Dnes a Domů a dvojího započtení do kapacity (čas nese odhad úkolu). | Doloženo |
| B4 | Nevybrané uplynulé dny v řadě bublinek mají **tlumeně šedou zkratku, číslo i podklad**; vybraný minulý den je fialový. | Computed barva textu i pozadí minulé nevybrané bublinky se liší od dneška/budoucnosti; vybraný minulý den má fialové pozadí. | Doloženo |
| B5 | Kalendář ukazuje **zdroj a čerstvost** („aktualizováno 8:00“), stav **Odpojeno → Připojit** a **Zastaralé → Obnovit** bez tvrzení o volné kapacitě a prázdný stav „Žádné události“. | Fixture čerstvý / zastaralý / odpojený zdroj a prázdný den: správný text a akce, žádná kapacita u zastaralého a odpojeného. | Doloženo |
| B6 | Časová osa pokrývá **všechny časované události vybraného dne** (rozsah podle událostí nebo posun celým dnem), nic se neořízne. | Fixture s událostí v 6:30 a 21:00: obě jsou na ose dosažitelné a čitelné. | Doloženo |
| B7 | **Potvrzená rezervace je vidět u svého úkolu** (čas v řádku Mého plánu / Dnes); blok na ose otevře tentýž úkol a nemá další vlastní checkbox. Výjimka B3: událost převedená na úkol má právě jeden ovladač Dokončit ve své úkolové položce na ose; potvrzená rezervace k ní nesmí přidat druhý. | Po schválení návrhu řádek úkolu ukazuje 11:00–11:30; klepnutí na blok otevře detail téhož úkolu; počet checkboxů se nezvýší. Samostatně ověřit převedenou událost podle B3: jediná úkolová reprezentace v čase události, jeden funkční Dokončit, žádný další ovladač ani duplicitní původní událost. | Doloženo |
| C1 | **Zastaralý návrh nelze schválit**: při změně úkolu (např. dokončení), relevantního kalendářového podkladu nebo revize členství od vzniku návrhu server zamítne, UI ukáže „Návrh už neplatí“ a nabídne nové posouzení. Schválení váže aktuální identitu, oprávnění a očekávané revize; změna členství zneplatní původní návrh i tehdy, když aktér nadále má oprávnění. | Samostatné syntetické případy: návrh nad revizí r a následně dokončení úkolu, nová konfliktní událost, změněná revize členství při zachovaném oprávnění aktéra. V každém případě server původní Schválit zamítne bez mutace cíle či externího účinku a UI nabídne nové posouzení; nový aktuální návrh oprávněného aktéra projde nejvýše jednou. Nedostupný/zastaralý kalendář viz C3. | Doloženo |
| C2 | **Dialog schválení ukazuje** cíl, cílovou Oblast a kdo k ní má přístup, kalendář a zda je viditelný ostatním, hodnoty před → po, konflikty a vratnost. | Na soukromé i sdílené fixture ověřit všechny údaje před potvrzením; po ztrátě oprávnění se nepovolený obsah nezobrazí a zápis je zamítnut. | Doloženo |
| C3 | **Čerstvost podkladu je v dialogu přímo vidět** („Volno podle kalendáře z 8:00“); rozbalení Proč? obsahuje jen zdůvodnění. U zastaralého či odpojeného zdroje lze zobrazit varování při čtení nebo řazení, nikdy tvrdit přesnou volnou kapacitu. Schválení konkrétní časové rezervace vyžaduje čerstvý připojený kalendář a novou autorizovanou serverovou kontrolu revize, dostupnosti a překryvů; bez ní je blokováno, pouhé varování nestačí. Pokud podklad nebo návrh již neplatí, je nutné nové posouzení podle C1. | Čerstvost je viditelná bez rozbalení. Samostatné fixture: po vytvoření návrhu zdroj zastará nebo se odpojí; i přímý pokus o schválení server zamítne bez rezervace, mutace cíle či externího účinku. UI ukáže stav zdroje a nabídne obnovu/připojení a nové posouzení. Po obnovení čerstvého zdroje ověřit novou autorizovanou kontrolu revize a překryvů: při konfliktu zamítnutí bez účinku; nový platný návrh bez konfliktu lze schválit nejvýše jednou. | Doloženo |
| C4 | **Po rozhodnutí zůstane výsledek a historie**: detail úkolu ukáže „Rezervace 11:00–11:30 · schváleno <čas> · Zrušit rezervaci“ (resp. odmítnutí); Zpět jen tam, kde je bezpečné. | Po schválení i odmítnutí je záznam v detailu úkolu i po reloadu; zrušení rezervace funguje. | Doloženo |
| C5 | **V Dnes je návrh bloku u svého úkolu** („✦ Návrh: 11:00–11:30 · Posoudit“), ne jako samostatná karta pod seznamem; v Mém plánu smí zůstat oddělená fialová plocha. | V Dnes je návrh v řádku / pod řádkem příslušného úkolu; Posoudit otevře týž dialog. | Doloženo |
| C6 | Jiskra ✦ i pro logo a Lumi Chat; návrh rozlišit plochou a textem. | G-C6 | Doloženo |

## D1–D5 — rychlé dokončení a odložení (#529, PR 7)

| ID | Očekávané chování (zdroj: UX-UI „Rychlé dokončení a odložení“, body 5, 8, 9) | Akceptace | Stav |
|---|---|---|---|
| D1 | Dokončení jedním klepnutím (nebo Enter/mezerník) na čtverec úkolu; řádek zůstane krátce viditelný, hlášení nabídne hlídané Zpět. | Přesně jeden zápis `PATCH …/status`; Zpět vrátí stav; klávesnice stejně. | Implementováno, k ověření v CI |
| D2 | Okno Kdy: ikona po najetí a při fokusu klávesnicí, mřížka 5 týdnů, Dál/Zpět, **Někdy**, **Odebrat Kdy**; uložení dne = 2 akce; den po termínu vyžaduje kontrolní krok; termín se nikdy nemění; telefon: tah doprava (ne od okraje, svislý posun neotevře), vždy i tlačítko. | Počet kliků a stav na serveru; Esc vrátí fokus; Someday nezávislé na `dueOn`; kontrast pixelovými svědky v Noci i Světlém na 390/1280. | Implementováno, k ověření v CI |
| D3 | ✦ Nejbližší vhodný termín: deterministický, s důvodem, uloží se až po Použít; „bez kalendáře“ při nečerstvém či chybějícím kalendáři; cizí soukromé úkoly, Kdy a Někdy výsledek neovlivní ani neuniknou (G-A2). | Fixture s plným zítřkem a volným pozítřkem; druhá identita; tělo odpovědi bez cizích dat. | Implementováno, k ověření v CI |
| D4 | Pozornost na Domů: Odložit otevře okno a posune Kdy; u upozornění na termín okno uvede „Termín zůstává“ a nabídne Skrýt. | Propadlé Kdy zmizí po posunu; termín beze změny. | Implementováno, k ověření v CI |
| D5 | Dokončení projektu: bez otevřených úkolů jedno klepnutí; s otevřenými úkoly volba „Dokončit i úkoly“ / „Zrušit“; atomický zápis; Zpět vrací projekt a právě dokončené úkoly; bez práva zápisu žádný ovladač a serverové zamítnutí; přidání úkolu do dokončeného projektu jej znovu otevře. | Jeden zápis, exaktní množina Zpět, hotový dřív zůstane hotový. | Implementováno, k ověření v CI |

Rozpočet V2: **7 PR celkem** (PR 7 = #529).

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
3. [#527](https://github.com/Kocooour/AI-executive/issues/527) — zbývající obrazovky a vrstvy v obou motivech, globální vzhled, dokončené položky tam, kde je autorizovaný model zobrazuje, a C6.
4. Dnes/Kalendář: rozsah, časové členství a soukromí (A2), časová osa a skryté události.
5. [#528](https://github.com/Kocooour/AI-executive/issues/528) — skutečný Návrh Lumi v Mém plánu, návrhy a schvalování: cílová Oblast, přístup, konflikty, zastaralost a audit.
6. Zbývající doložené body A1–C6 a integrační akceptace včetně všech gate v jednom cíleném Playwright scénáři / sadě kroků na 390/1280 px s izolovanými syntetickými daty.

Rozdělení je odhad a může se sloučit, nikoli záminka k sérii čistě technických či fixture-only PR. Zachovat pravidla AGENTS.md a vyžádat rozhodnutí vlastníka před překročením šesti PR. Všech 16 ID je mapováno na ověřitelné požadavky; milník se uzavře až s doloženými testy všech gate. Jeden společný end-to-end gate navazuje na vizuální akceptaci z ROADMAP; bez důkazů žádný PASS. Dokumentační evidence nespouští runtime, nemění data, ACL, příznaky ani neopravňuje nasazení.

**Upřesnění rozsahu vlastníkem 4. 12. 2026:** v PR 2 (#525) zůstávají všechny skutečně dostupné prvky shellu/Mého plánu/Nastavení, jejich typografie, kontrast, osm screenshotů, statická offline cache písem a bezpečný offline fallback. Nezavádět nový datový zdroj návrhů ani nový seznam dokončených úkolů kvůli vizuálnímu testu. Dokončené položky na existujících autorizovaných obrazovkách ověřit v PR 3, skutečný návrh v PR 5; celkové V2 gate zůstávají otevřené do jejich doložení. Offline reload autorizovaných dat je samostatný architektonický milník [#526](https://github.com/Kocooour/AI-executive/issues/526), mimo rozpočet šesti PR V2; žádná změna bezpečnostního modelu bez schválení jeho návrhu.
