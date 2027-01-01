# Rozhodnutí vlastníka Lumi: vizuální styl Design v2 „Noc“

- **Datum:** 2026-12-03
- **Status:** schválený cílový vizuální styl; **nejde o tvrzení, že je implementovaný, ani o souhlas s nasazením, resetem dat či zapnutím příznaků**
- **Navazuje na:** [Lumi Design v1.0](../UX-UI.md#lumi-design-v10--závazné-grafické-principy-schváleno-2026-11-04), [jednoduché obrazovky](../proposals/2026-11-jednoduche-obrazovky.md), [revize UI 2026-11-05](2026-11-05-ui-revize-a-vertikalni-rez.md)
- **Podklad:** vzorové obrazovky na plátně vlastníka *Lumi – redesign UI (styl Copilot)*, stránka „Návrh podle Design v1.0“ (soukromý odkaz vlastníka); cílové tokeny [lumi-v2-noc-target-tokens.json](../design-system/lumi-v2-noc-target-tokens.json)

## Rozhodnutí

1. **Design v2 „Noc“ je vizuální vrstva nad Lumi Design v1.0.** Vychází z vizuálního jazyka keynote Microsoft Copilot / Work IQ („Freedom to build. Confidence to govern.“): tmavý fialový přechod, duhový přechod v textu a okrajích, neonová linka. **Informační architektura, navigace, rozsahy Vše / Osobní / Sdílené, Oblasti, stavové ikony (čtverec/kruh, pozornost jen konturou), Návrh Lumi s jiskrou ✦, Proč?, schvalování, přístupnost a bezpečnostní pravidla v1.0 platí beze změny.**
2. **Nahrazuje se bod „Vizuální styl“ v1.0** (bílé plochy a pastelové pozadí). Platí tmavé plochy a jemně průsvitné bloky Oblastí podle tabulky níže.
3. **Výchozí motiv je vždy Noc**, bez ohledu na nastavení systému. Světlý motiv zůstává volbou v Nastavení (přepínač dál jen v Nastavení). Tím se mění bod 2 [rozhodnutí 2026-11-05](2026-11-05-ui-revize-a-vertikalni-rez.md) v části „výchozí volba sleduje systém“. Volba „Podle systému“ zaniká; Nastavení nabízí jen Noc a Světlý. **Migrace uložené volby:** chybějící, „Podle systému“, „Tmavý“ i neznámá hodnota → Noc; výslovně zvolený „Světlý“ se zachová a přežije aktualizaci i reload.
4. **Písmo je Figtree všude** — v Noci i ve světlém motivu, na všech obrazovkách a sdílených vrstvách (náhrada Segoe UI Variable); druhý řádek titulku Source Serif 4. Písma se hostují lokálně kvůli offline PWA. Nahrazuje „SF Pro / systémové písmo“ v1.0; velikosti a tučnosti zůstávají v rozmezí v1.0.

## Co v2 mění

| Prvek | v1.0 (platí dál) | Vzhled v2 „Noc“ |
|---|---|---|
| Plochy | jeden výrazný nadpis, klidné plochy | přechod `#2B1263 → #1A0C3A → #140A2A` (165°), jeden dekorativní růžový opar vpravo dole (pod obsahem nejvýše 12 % krytí) |
| Rozsahy | Vše `#8B5CF6`, Osobní `#16A34A`, Sdílené `#2563EB` | v Noci zesvětlené odstíny `#A78BFA`, `#4ADE80`, `#60A5FA`; **neonová linka 3 px nahoře v barvě zvoleného rozsahu** |
| Oblasti | nenadepsané podbarvené bloky | `rgba(74,222,128,.09)`, `rgba(96,165,250,.10)`, `rgba(244,114,182,.10)` |
| Stavy | čtverec/kruh, jen kontura, hotovo šedé s fajfkou | kontury `#F87171`, `#FBBF24`, neutrální `#B9AEE0`, hotovo `#B3AAD2` (tlumená levandulová odvozená z `textSecondary`, rozhodnutí vlastníka 3. 12.; nahrazuje `#94A3B8`) |
| Návrh Lumi | fialová plocha, ✦, „Návrh Lumi“, „Posoudit“ | přerušovaný okraj `#B49BFF`, fialovorůžová výplň, text `#E3C6FF`; jiskru ✦ smí nově nést i logo Lumi a tlačítko Lumi Chat, návrh proto rozlišuje přerušovaná fialová plocha a texty „Návrh Lumi“ a „Posoudit“ |
| Titulek | H1 ~32 px | H1 32 px bílý + volitelný druhý řádek Source Serif 4 (≥ 24 px) v duhovém přechodu, **jen se skutečným údajem**; žádné pozdravy. Ve světlém motivu tmavší varianta přechodu `rainbow.textLight` |
| Pozornost na Domů | ≤ 5 karet, důvod, Proč?, Odložit, Skrýt | karty s 1px duhovým okrajem |
| Plovoucí vrstvy | sheet, schválení | duhový horní okraj nad ztmavením |
| Quick Capture | FAB na telefonu i počítači | 56 px, výplň akce `#8C7BFF`, tmavá ikona |
| Akce, fokus | – | jediná akční barva `#8C7BFF` (text `#150A33`), fokus tyrkysový `#9BE7FF` |

Duhový přechod se nikdy nepoužívá jako výplň plochy ani tlačítka a v textu jen od 24 px. Barva nikdy není jediným nositelem stavu, rozsahu ani oprávnění.

**Přednost hodnot:** v Noci mají přednost hodnoty této tabulky a v2 tokenů před každou barvou, plochou a písmem z v1.0 (UX-UI, design-system README, návrh obrazovek). Hexadecimální hodnoty v1.0 platí pro světlý motiv a jako referenční základ významů; významové invarianty v1.0 platí v obou motivech.

## Kontrast na skutečně složeném podkladu

- Měří se **funkční podklad**, tj. sRGB složení skutečné vrstvy pod textem či konturou: kterýkoli bod přechodu, `surface`/`surfaceRaised`, volitelně opar, tónování bloku Oblasti, `surfaceGlass`, nebo plocha Návrhu Lumi (ta leží přímo na základu, případně na povoleném oparu, nikdy na tónování Oblasti ani `surfaceGlass`) — nikoli jen `app-bg`. Akceptační test vzorkuje vykreslené pixely za každým textem a funkční konturou.
- **Opar je dekorativní.** Plné krytí 20 % smí mít jen v prázdném dekorativním prostoru nad tmavšími body přechodu; pod textem, řádky, bloky Oblastí a ovládacími prvky je efektivní krytí nejvýše 12 % a opar nikdy neleží nad horním bodem `#2B1263`. (Při 20 % pod osobním blokem by hotový text `#94A3B8` měl jen ≈ 4,0:1.)
- Nejhorší povolený funkční podklad vychází ≈ RGB(63,61,94). Na něm: hotový text a výplň `#B3AAD2` ≈ 4,7:1, sekundární text `#C9BFE6` ≈ 5,9:1, nebezpečí `#FF8FA3` ≈ 4,8:1; kontury červená `#F87171` ≈ 3,7:1, neutrální `#B9AEE0` ≈ 5,0:1, Sdílené `#60A5FA` ≈ 4,1:1, Vše `#A78BFA` ≈ 3,8:1. Text na akční barvě `#150A33`/`#8C7BFF` ≈ 5,7:1.
- **Velké titulky (rozhodnutí vlastníka 3. 12. 2026):** minimum **3 : 1** platí jen pro text nejméně 24 CSS px při běžné váze nebo 18,67 CSS px tučně. Běžný text včetně dokončených položek zůstává na **4,5 : 1**, funkční kontury na 3 : 1. Duhový druhý řádek titulku má dál minimum 24 px a měří se **po celé délce přechodu** (sRGB interpolace mezi zastávkami) na všech povolených složených podkladech v obou motivech: Noc nejhůře ≈ 3,04 : 1 (zastávka `#A66BFF` na nejhorší kombinaci Oblasti a glass; samotné podklady titulku s oparem a glass ≈ 3,6 : 1), světlý motiv s variantou `#0E7490 → #4F46E5 → #7C3AED → #C026D3` nejhůře ≈ 3,86 : 1 na bílé, `#F8FAFC`, pastelech Oblastí i ploše návrhu. Výjimka sama neznamená automatický PASS; rozhoduje měření vykreslených pixelů.
- **Funkční kontury** (stav pozornosti, neutrální a hotový symbol, fokus, okraj Návrhu Lumi, indikátor zvoleného rozsahu, okraj ovládacího prvku, který jej jako jediný vymezuje) musí mít ≥ 3:1 na každém funkčním podkladu. **Dekorativní kontury** (`line`, `lineStrong`, duhové okraje, neonová linka, opar) nenesou samy žádný stav, rozsah ani oprávnění a minimu 3:1 nepodléhají.

## Další rozhodnutí vlastníka 3. 12. 2026 ([komentář v PR](https://github.com/Kocooour/AI-executive/pull/522#issuecomment-7375656124))

- **Migrace motivu potvrzena:** uložené `system` a `dark` → Noc, výslovný Světlý zůstává, volba „Podle systému“ v Nastavení zaniká.
- **A2 — Dnes a seznam úkolů v Kalendáři sledují globální filtr Vše / Osobní / Sdílené.** Při Vše zahrnují i oprávněné cizí a nepřidělené sdílené úkoly s uvedeným řešitelem. **Jediným osobním pohledem zůstává Můj plán.** Cizí a nepřidělené sdílené úkoly se do dne řadí **jen podle společného termínu** (Kalendář: den termínu; Dnes: termín dnes nebo po termínu; bez termínu k žádnému dni); vlastní práce podle mého Kdy a přijatých bloků. Osobní Kdy, přijatý blok, priorita ani attention stav jiného člena nikdy neovlivní členství, pořadí ani počty (rozhodnutí vlastníka 3. 12. 2026). Cizí soukromé úkoly se nezobrazují nikdy.
- **C6 — jiskra ✦** smí označovat i logo Lumi a tlačítko Lumi Chat (mění [rozhodnutí 2026-11-05](2026-11-05-ui-revize-a-vertikalni-rez.md) bod 1). Návrh Lumi zůstává rozlišitelný přerušovanou fialovou plochou, textem „Návrh Lumi“ a „Posoudit“.

- **Paleta světlého titulku potvrzena vlastníkem 3. 12. 2026:** `#0E7490 → #4F46E5 → #7C3AED → #C026D3`; minima kontrastu a měření celé délky přechodu zůstávají závazná.
- **Rozpočet V2:** vlastník delegoval jeho navýšení dle odhadu; nový limit šest PR celkem včetně tohoto dokumentačního PR #522. **Rozhodnutí vlastníka 4. 12. 2026 zvyšuje rozpočet na 7 PR celkem** o samostatný implementační PR [#529](https://github.com/Kocooour/AI-executive/issues/529) (rychlé dokončení a odložení ve stylu Things). [Matice požadavků a akceptace A1–C6](../proposals/2026-12-03-v2-prototype-acceptance.md) eviduje rozsah, otevřené podklady i rozdělení implementace. Všech 16 ID je doloženo přepisem revize prototypu; akceptace vyžaduje důkazy ke všem gate.

## Vzorové obrazovky

Můj plán (iPhone, výchozí), Domů / Denní brief, Kalendář (jeden den, bublinky), Projekty, Detail úkolu (celostránkový), Schválení Návrhu Lumi (sheet), Můj plán s inspektorem (počítač). Plátno je soukromé; při rozporu mezi plátnem a textem platí tento dokument, [UX-UI.md](../UX-UI.md) a cílové tokeny. **Změněno 2026-12-31:** pro rozvržení je závazné plátno, viz [Shoda s plátnem](2026-12-31-shoda-s-platnem.md).

## Hranice

- Dokument mění **cílový vzhled**, ne runtime. `tokens.json` a vygenerovaný `tokens.css` se mění až implementačním PR (UI-T2) s kontrastními testy Noci i světlého motivu.
- Kontrast: běžný text ≥ 4,5:1, velké titulky ≥ 3:1, funkční kontury ≥ 3:1 na každém funkčním podkladu podle kapitoly výše, v Noci i ve světlém motivu; ověřit testem nad vykreslenými pixely.
- Bezpečnostní, datová a akceptační pravidla v1.0, ARCHITECTURE.md a AGENTS.md se nemění.

## Upřesnění rozsahu implementace — 4. 12. 2026

Vlastník schválil oddělení funkčních změn od prvního vizuálního průchodu #524/#525. Zůstává schválený vizuální cíl i kontrastní limity; nemění se IA, ACL ani datový model. V #525 ověřit skutečně dostupné prvky, typografii 32/48 px a 26/42 px podle cílových tokenů, osm screenshotů, lokální statická písma offline a stávající bezpečný offline fallback. Dokončené položky ověřit na existujících autorizovaných obrazovkách v [#527](https://github.com/Kocooour/AI-executive/issues/527) (PR 3), skutečný Návrh Lumi v [#528](https://github.com/Kocooour/AI-executive/issues/528) (PR 5). Offline reload s autorizovanými daty je přesunut do samostatného architektonického milníku [#526](https://github.com/Kocooour/AI-executive/issues/526), nikoli označen za splněný; žádné nové cachování soukromých dat ani změna chování bez samostatného bezpečnostního rozhodnutí. Rozpočet šesti PR V2 se nemění.

## Rychlé dokončení a odložení — #529 (PR 7 ze 7)

Rozhodnutí vlastníka 4. 12. 2026: dokončení jedním klepnutím na čtverec (úkol) či kruh (projekt) s hlídaným Undo; **odložení mění jen Kdy, nikdy termín**; okno Kdy s mřížkou 5 týdnů (Dál/Zpět), volbami **Někdy**, **Odebrat Kdy** a **✦ Nejbližší vhodný termín** (nejvýše dvě akce); tah doprava na telefonu s povinnou alternativou bez gesta; **Odložit** u Pozornosti na Domů používá totéž okno. Rozpočet V2 je tím **7 PR celkem**.

**Rozhodnutí vlastníka 6. 12. 2026 (explicitní výjimka z omezení „bez změny datového modelu“):**

- **Someday („Někdy“)** je třetí trvalý osobní stav Kdy odlišný od „bez Kdy“, od konkrétního dne i od společného termínu `dueOn`. Aditivní změna cílového schématu v28: samostatná tabulka osobního stavu s vyloučením vůči dni, bez fiktivního data. Skupina „Někdy“ je sbalená, na konci Mého plánu, mimo Dnes/Nadcházející/Bez data a mimo počet v titulku.
- **Dokončení projektu** se přidává do cílového modelu (stav a čas dokončení projektu, revize, autorizovaný zápis s ACL, CAS, idempotencí, receiptem a hlídaným Undo). Projekt bez otevřených úkolů se dokončí jedním klepnutím; s otevřenými úkoly volba „Dokončit i úkoly“ / „Zrušit“; „Dokončit i úkoly“ je jeden atomický zápis a Zpět vrací právě tyto úkoly. Přidání úkolu do dokončeného projektu projekt atomicky znovu otevře a UI to oznámí.
- Obrazovky tohoto PR: Můj plán, detail úkolu, Pozornost na Domů a kruh v seznamu projektů; Dnes, Nadcházející a seznamy úkolů projektu přesouvá [#532](https://github.com/Kocooour/AI-executive/issues/532).
- Migrace v27 → v28 je aditivní a ověřená na syntetických datech. **Rozhodnutí vlastníka 6. 12. 2026:** po sloučení #533 další deploy `main` s profilem `personal-v1` automaticky migruje produkční cílové úložiště na v28, stejně jako v27 (`deploy-safe.sh` → `scripts/target-staging-upgrade-inbox.mjs --apply`), bez samostatného příznaku. Deploy dál spouští jen vlastník po plné Browser E2E přesného SHA a ověřené záloze podle AGENTS.md; návrat ke staršímu kódu je možný jen schválenou obnovou `target/` z této zálohy. Nové příznaky patří do profilu `personal-v1` (aktivace nasazením).

**Přijaté odchylky implementace PR 7 / #529 (koordinátor, 6. 12. 2026):**

1. Someday přežije dokončení úkolu (řádek Někdy se při dokončení nemaže), takže Undo jej obnoví bez dalšího stavu; maže se jen při ztrátě práva plánovat úkol. Dny se řídí dosavadním pravidlem.
2. Smazání či Undo úkolu přidaného do dokončeného projektu projekt znovu neuzavře; automatické znovuotevření se eviduje jen jako receipt `auto_reopen`.
3. V detailu úkolu zůstává dosavadní Dnes/Zítra a pole data; přibylo tlačítko „Naplánovat“ s oknem Kdy (nenahrazuje je).
4. (Neakceptováno, opraveno.) Pozornost na Domů má jediné ovládání odložení „Odložit“ (okno Kdy); starý výběr „Skrýt na čas“ je sekundární akce uvnitř okna, ne druhé tlačítko v řádku. **Nahrazeno rozhodnutím vlastníka 2026-12-09 ([#534](https://github.com/Kocooour/AI-executive/issues/534)):** okno Kdy nemá žádná skrývací ani odkládací tlačítka (jako Things); trvalé skrytí je jen „Skrýt“ na kartě.
5. Release guard HTTP zápisu stavu projektu znovu ověřuje identitu, ale nepoužívá linearizační guard oblasti jako úkolové zápisy; ochranu zajišťují CAS, receipt a ACL uvnitř transakce.
6. Stav projektu nemá samostatnou receipt route; nejistý zápis klient bere jako nejistý, Undo používá serverový receipt.
7. Kapacita při čerstvém kalendáři (`load+calendar`) je ověřena jen jednotkově; žádný prohlížečový test nepoužívá čerstvý zdroj kalendáře.
8. „Druhá identita“ v e2e je naplněna přímo v databázi (bez druhého přihlášení); je prokázána na úrovni HTTP a jednotkových testů, nikoli skutečnou druhou relací.
