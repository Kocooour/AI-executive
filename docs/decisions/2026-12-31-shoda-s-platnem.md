# Rozhodnutí vlastníka Lumi: plátno V2 „Noc“ je závazné i pro rozvržení

- **Datum:** 2026-12-31
- **Status:** schváleno zahájení milníku „Shoda s plátnem“ (3 PR); nejde o souhlas se sloučením, nasazením ani se změnou dat či příznaků
- **Navazuje na:** [Design v2 „Noc“](2026-12-03-design-v2-noc.md), plátno vlastníka *Lumi – redesign UI (styl Copilot)*, stránka „Návrh podle Design v1.0“ (soukromý odkaz)

## Proč

Rozhodnutí z 3. 12. popsalo v2 jako vizuální vrstvu a při rozporu dalo přednost textu před plátnem. Implementace proto převzala barvy, písma a efekty, ale obrazovky zůstaly v původním rozvržení. Akceptace V2 měřila barvy, písma a kontrast, nikoli podobu s plátnem.

## Rozhodnutí

1. **Plátno je závazné i pro rozvržení:** pořadí a umístění prvků, hustotu řádků, rámečky a horní a spodní lištu.
2. **Přednost před plátnem mají** pravidla bezpečnosti a oprávnění, přístupnost (cíle 44 px, kontrast, ovládání klávesnicí a čtečkou) a pozdější výslovná rozhodnutí vlastníka. Každá taková odchylka se vypíše v PR.
3. **Obrazovky nevymýšlejí data.** Prvek plátna bez autorizovaného zdroje se vynechá. Obecný Návrh Lumi zůstává v [#528](https://github.com/Kocooour/AI-executive/issues/528).
4. **Každý PR přiloží srovnávací snímky** plátna a aplikace. Vlastník je schválí před sloučením.

## Rozsah

| PR | Obsah |
|---|---|
| 1 | Můj plán, horní lišta a spodní navigace |
| 2 | Domů a detail úkolu |
| 3 | Kalendář a Projekty |

## Známé odchylky po PR 1

- Přepínač rozsahu se přesunul zpod nadpisu do horní lišty (mění umístění z [#574](https://github.com/Kocooour/AI-executive/issues/574); stále je právě jeden). Do šířky 1000 px je to jedno tlačítko s nabídkou.
- Výběr dne zůstává v řádku nadpisu, protože plátno pro něj nemá ovládací prvek.
- Nadpis na počítači zůstává 48 / 42 px (rozhodnutí 4. 12.), jiskra ✦ u Lumi Chatu podle C6 a kruh u Projektů podle Design v1.0.
- Hledání na počítači má kontrastnější obrys než na plátně kvůli minimu 3 : 1.
- Kalendářové události, časy rezervací a hotové úkoly v Mém plánu na plátně jsou, cílové čtení plánu je zatím neposkytuje.
