# Rozhodnutí vlastníka Lumi: vizuální styl Design v2 „Noc“

- **Datum:** 2026-12-03
- **Status:** schválený cílový vizuální styl; **nejde o tvrzení, že je implementovaný, ani o souhlas s nasazením, resetem dat či zapnutím příznaků**
- **Navazuje na:** [Lumi Design v1.0](../UX-UI.md#lumi-design-v10--závazné-grafické-principy-schváleno-2026-11-04), [jednoduché obrazovky](../proposals/2026-11-jednoduche-obrazovky.md), [revize UI 2026-11-05](2026-11-05-ui-revize-a-vertikalni-rez.md)
- **Podklad:** vzorové obrazovky na plátně vlastníka *Lumi – redesign UI (styl Copilot)*, stránka „Návrh podle Design v1.0“ (soukromý odkaz vlastníka); cílové tokeny [lumi-v2-noc-target-tokens.json](../design-system/lumi-v2-noc-target-tokens.json)

## Rozhodnutí

1. **Design v2 „Noc“ je vizuální vrstva nad Lumi Design v1.0.** Vychází z vizuálního jazyka keynote Microsoft Copilot / Work IQ („Freedom to build. Confidence to govern.“): tmavý fialový přechod, duhový přechod v textu a okrajích, neonová linka. **Informační architektura, navigace, rozsahy Vše / Osobní / Sdílené, Oblasti, stavové ikony (čtverec/kruh, pozornost jen konturou), Návrh Lumi s jiskrou ✦, Proč?, schvalování, přístupnost a bezpečnostní pravidla v1.0 platí beze změny.**
2. **Nahrazuje se bod „Vizuální styl“ v1.0** (bílé plochy a pastelové pozadí). Platí tmavé plochy a jemně průsvitné bloky Oblastí podle tabulky níže.
3. **Výchozí motiv je vždy Noc**, bez ohledu na nastavení systému. Světlý motiv zůstává volbou v Nastavení (přepínač dál jen v Nastavení). Tím se mění bod 2 [rozhodnutí 2026-11-05](2026-11-05-ui-revize-a-vertikalni-rez.md) v části „výchozí volba sleduje systém“.
4. **Písmo je Figtree všude** (náhrada Segoe UI Variable), druhý řádek titulku Source Serif 4. Písma se hostují lokálně kvůli offline PWA. Nahrazuje „SF Pro / systémové písmo“ v1.0; velikosti a tučnosti zůstávají v rozmezí v1.0.

## Co v2 mění

| Prvek | v1.0 (platí dál) | Vzhled v2 „Noc“ |
|---|---|---|
| Plochy | jeden výrazný nadpis, klidné plochy | přechod `#2B1263 → #1A0C3A → #140A2A` (165°), jeden růžový opar vpravo dole |
| Rozsahy | Vše `#8B5CF6`, Osobní `#16A34A`, Sdílené `#2563EB` | v Noci zesvětlené odstíny `#A78BFA`, `#4ADE80`, `#60A5FA`; **neonová linka 3 px nahoře v barvě zvoleného rozsahu** |
| Oblasti | nenadepsané podbarvené bloky | `rgba(74,222,128,.09)`, `rgba(96,165,250,.10)`, `rgba(244,114,182,.10)` |
| Stavy | čtverec/kruh, jen kontura, hotovo šedé s fajfkou | kontury `#F87171`, `#FBBF24`, neutrální `#B9AEE0`, hotovo `#94A3B8` |
| Návrh Lumi | fialová plocha, ✦, „Návrh Lumi“, „Posoudit“ | přerušovaný okraj `#B49BFF`, fialovorůžová výplň, text `#E3C6FF` |
| Titulek | H1 ~32 px | H1 32 px bílý + volitelný druhý řádek Source Serif 4 v duhovém přechodu, **jen se skutečným údajem**; žádné pozdravy |
| Pozornost na Domů | ≤ 5 karet, důvod, Proč?, Odložit, Skrýt | karty s 1px duhovým okrajem |
| Plovoucí vrstvy | sheet, schválení | duhový horní okraj nad ztmavením |
| Quick Capture | FAB na telefonu i počítači | 56 px, výplň akce `#8C7BFF`, tmavá ikona |
| Akce, fokus | – | jediná akční barva `#8C7BFF` (text `#150A33`), fokus tyrkysový `#9BE7FF` |

Duhový přechod se nikdy nepoužívá jako výplň plochy ani tlačítka a v textu jen od 24 px. Barva nikdy není jediným nositelem stavu, rozsahu ani oprávnění.

## Vzorové obrazovky

Můj plán (iPhone, výchozí), Domů / Denní brief, Kalendář (jeden den, bublinky), Projekty, Detail úkolu (celostránkový), Schválení Návrhu Lumi (sheet), Můj plán s inspektorem (počítač). Plátno je soukromé; při rozporu mezi plátnem a textem platí tento dokument, [UX-UI.md](../UX-UI.md) a cílové tokeny.

## Hranice

- Dokument mění **cílový vzhled**, ne runtime. `tokens.json` a vygenerovaný `tokens.css` se mění až implementačním PR (UI-T2) s kontrastními testy Noci i světlého motivu.
- Kontrast: text ≥ 4,5:1, kontury stavových ikon a ovládacích prvků ≥ 3:1 na `app-bg` i na blocích Oblastí; ověřit testem.
- Bezpečnostní, datová a akceptační pravidla v1.0, ARCHITECTURE.md a AGENTS.md se nemění.
