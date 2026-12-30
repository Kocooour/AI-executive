# Měření vztahů v paměti Lumi

Krok 0 z issue [#596](https://github.com/Kocooour/AI-executive/issues/596) porovnává odpovědi z původních vět s odpověďmi podpořenými ručními vazbami a zvlášť měří návrhy vazeb. Používá 30 smyšlených vět a 30 českých otázek přes jednu až tři vazby. Součástí jsou skutečně odlišitelní jmenovci i nejednoznačné odkazy, chybějící údaje, rozporná tvrzení, časová platnost a citovaný příkaz jako rušivý text.

## Spuštění na Mac mini

Na Macu, který už provozuje ověřený lokální model Lumi s OpenAI-kompatibilním rozhraním, stačí Node.js 22 nebo novější a složka `scripts/memory-relations-eval`. Doplň skutečný port tohoto modelu. Výchozí ID `default_model` ponech, pokud ho služba používá pro již načtený model.

```sh
node scripts/memory-relations-eval/run.mjs \
  --base-url http://127.0.0.1:8000/v1 \
  --model default_model > memory-relations-eval.json
```

Zkušební skript pro jeden běh posílá 90 samostatných požadavků bez historie. Režimy A a B se střídají po otázkách, aby zahřívání modelu méně ovlivnilo porovnání odezvy. Nastavení generování odpovídá lokálnímu volání Lumi (`temperature=0`, `max_tokens=1200`, režim uvažování vypnutý). Volitelně lze vybrat `--modes A,B,C`, zopakovat průchod pomocí `--repeats 2` nebo změnit limit jednoho požadavku pomocí `--timeout-ms 120000`.

Skript čte pouze přibalenou smyšlenou sadu. Požadavky posílá přímo na `127.0.0.1` nebo `[::1]`, bez proxy a přesměrování. U modelu se sleduje jen dokončená textová odpověď. Test s falešným lokálním serverem lze spustit příkazem `node --test tests/memory-relations-eval.test.mjs`.

## Co porovnat

- **A — věty.** Model dostává originální blok `MEMORY` v1 a běžný dotaz v češtině. Zkušební zadání A i B požaduje JSON a výslovně popisuje, co dělat při nejasné identitě (`ambiguous`) nebo rozporných údajích (`conflict`). Dnešní chat posílá tento blok bez těchto doplňků. Dobrý výsledek A ukazuje, co model umí se samotnými větami a výslovným zadáním pro měření. Chování dnešního chatu vyžaduje samostatné ověření.
- **B — věty a vazby.** K témuž zadání se přidá ručně anotovaný seznam vazeb. `S01` odkazuje na první nečíslovanou odrážku v `MEMORY`, `S02` na druhou a tak dále. Klíč `já` označuje vlastníka, který se ptá. Model má v A i B všech 30 vět.
- **C — návrhy vazeb.** Model dostává vždy jedinou větu, její identifikátor a malý slovník známých názvů a variant. Každý návrh musí nést přesné číslo zdrojové věty. Kontrola ověřuje doslovnou oporu vztahu a případné platnosti, doslovné hodnoty nebo jednoznačnou zmínku známého názvu. Ruční anotace se porovnávají až s výstupem modelu.

Report uvádí úspěšnost, medián a 95. percentil odezvy pro každý režim a typ případu. U A a B je člení také podle počtu vazeb. Úspěšnost je podíl zcela správných případů ze všech pokusů včetně chyb komunikace a formátu. Pořadí hodnot při hodnocení A a B nehraje roli. Při chybách komunikace nebo formátu skript vypíše celý report a vrátí stav 1.

Přehled `pairedAnswers` uvádí celkový počet dvojic a seznamy `onlyA` a `onlyB` s identifikátorem otázky a průchodem. Při spuštění jediného režimu odpovědí je dvojic nula. U rozdílů zkontroluj konkrétní odpovědi v `cases`, zejména u delších řetězců, jmenovců a chybějících nebo rozporných údajů. Rozdíl několika otázek v této sadě posuzuj spolu s opakováním a druhem chyb.

V režimu C udávají `matched`, `missing` a `strictUnexpected` výsledek přesného porovnání včetně znění vztahu. `precision` je podíl přesných shod ze všech návrhů, včetně odmítnutých. `recall` je podíl přesných shod ze všech očekávaných vazeb. `noLinks` počítá platné prázdné návrhy. Odmítnutá vazba a nečitelná odpověď mají vlastní diagnózy.

Doplňková kontrola C počítá v `endpointsMatched` přijaté návrhy se stejným zdrojem, konci, směrem a platností. Uznává i ručně uvedené varianty názvů a počítá každé odlišné znění vztahu zvlášť, i když se vztahují ke stejné očekávané vazbě. Formulace bez přesné shody se zároveň objeví v `strictUnexpected`. Každý výsledek je v `endpointMatches` daného případu vedle očekávané vazby a údaje o přesné shodě. U shody konců bez přesné shody zkontroluj ručně, zda návrh zachoval význam vztahu.

`reversed` počítá obrácený směr při shodě zdroje, konců a platnosti. `unexpected` počítá ostatní přijaté návrhy mimo obě skupiny, například návrhy se záměnou jednoho konce nebo chybějící platností. Pokud běh obsahuje mnoho technických chyb nebo nečitelných odpovědí, posuď jejich příčinu před závěrem o schopnostech modelu.

K issue #596 zapiš skutečný model a jeho verzi, revizi testu, souhrn A/B/C a konkrétní sporné případy. Pokud A odpovídá dostatečně dobře pro zamýšlené použití, vazby se pro odpovědi stavět nemusí. Pokud návrhy v C často obsahují věcné chyby, vazby je potřeba potvrzovat jednotlivě. Hranici dostatečné kvality podle výsledků posoudí vlastník.

Test s falešným serverem ověřuje skript a vyhodnocení. Výsledek skutečného modelu se zaznamená po měření na Macu.
