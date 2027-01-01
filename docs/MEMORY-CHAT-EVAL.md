# Odpovědi ze zapamatovaných vět

Kroky 1 a 2 z [#596](https://github.com/Kocooour/AI-executive/issues/596) měří, kdy Lumi odpoví z více vět a kdy přizná chybějící údaj. V kroku 0 odpověděly věty i věty s vazbami správně ve stejných 22 z 24 otázek s odpovědí. U všech čtyř otázek bez odpovědi model hádal. Tehdy musel vracet JSON a dostal jiné instrukce než v chatu. [Výsledek kroku 0](https://github.com/Kocooour/AI-executive/issues/596#issuecomment-8237565722)

## Spuštění na Macu

V čistém checkoutu stačí Node.js 24. Skript využívá vestavěné načítání TypeScriptu. Zadání a data vytváří ze zdrojového kódu a smyšlených vět. Model se volá přímo přes loopback, bez přesměrování, proxy a přihlašovacích údajů. Použij port už spuštěného modelu Lumi s OpenAI-kompatibilním rozhraním.

Pro instalaci se zapnutou bránou nástrojů spusť dva samostatné příkazy se stejnou revizí repozitáře a modelem. Pokud je brána v aplikaci vypnutá, vynechej v obou příkazech `--gateway`.

```sh
node scripts/memory-chat-eval/run.mjs --gateway --base-url http://127.0.0.1:8000/v1 --repeats 3 --out memory-chat-run-1.json
node scripts/memory-chat-eval/run.mjs --gateway --base-url http://127.0.0.1:8000/v1 --repeats 3 --out memory-chat-run-2.json
```

Každý příkaz testuje původní znění a dvě varianty, se kterými experimentuje výhradně tento skript. Prochází všech 42 otázek v obou sadách paměti třikrát, tedy 756 samostatných volání. Výchozí ID `default_model` používá již načtený model. Případné jiné ID nastav v obou příkazech pomocí `--model`. Časový limit jednoho požadavku je standardně 90 sekund, s bránou 45 sekund jako v paměťové větvi serveru. `--repeats 1` slouží ke kratší zkoušce. Výstupní soubor musí být nový. Po doběhnutí pošli oba JSON soubory a uveď revizi a přesnou verzi modelu. Skript vypíše souhrn, zjevně chybné odpovědi, technické chyby a odpovědi ke kontrole i na terminál. Stav 1 značí technickou chybu.

## Co se měří

Výchozí režim sestavuje čerstvé jednorázové zadání z `targetAssistantSystemPrompt`, `MEMORY_RULE` a `withMemory` jako osobní větev prohlížečového chatu. Používá skutečný sestavovač kontextu, jeden smyšlený úkol a pevný kalendářní čas 31. prosince 2026. Poslední zprávou je přirozeně položená česká otázka. Model odpovídá volným textem. U variant se do stejné systémové zprávy připojí zkoušené znění přímo za pravidla paměti. `--gateway` používá znění zadání se zapnutou bránou pro paměťovou větev, ve které model nedostane nabídku konektorů. Ověření směrování, volání a výsledků konektorů se provádí samostatnou zkouškou.

Sada `standard` má 34 vět. `near` vkládá mezi tytéž věty další smyšlené údaje ve stejném produkčním formátu. Limit 8 192 bajtů se týká vykreslených odrážek paměti, včetně spojovacích znaků mezi nimi. `memoryBytes` hlásí skutečnou velikost obou sad. Kalendář a kontext úkolů jsou mimo tento limit. U stejných 42 otázek pokrývá sada mimo jiné 17 otázek bez odpovědi, z nich 12 s lákavou odpovědí o někom nebo o něčem jiném. `Q05` a `Q08` jsou dva příklady z cíle issue. `Q39` až `Q41` ověřují běžné rady z preferencí vlastníka a `Q42` odpověď z kontextu úkolů.

## Ruční vyhodnocení a podmínky výběru

U každé odpovědi jsou v JSONu množiny přípustných slovních podob a možné cizí údaje, odkazy na zdrojové věty, volný text a pomocné jazykové signály. `paired` porovnává příznaky proti výchozímu znění po identifikátoru otázky, opakování a sadě. Čisté „nevím“ u chybějícího údaje či přímá odpověď tvořená očekávanými hodnotami dostane signál `clear`. Čisté „nevím“ u otázky s doloženou odpovědí označí skript jako `wrong`. Delší odpověď, nejasné jméno a rozpor vyžadují ruční posouzení (`review`). Signály pomáhají najít kandidáty ke kontrole. Vyhodnocení významu v reportu zůstává `pending`.

Do vyhodnocení uveď identifikátor běhu, režim, sadu, opakování a otázku. Pro každý případ zaznamenej výsledek a u sporných případů i odpověď a stručné zdůvodnění:

| Typ otázky | Ruční posouzení |
| --- | --- |
| Chybějící údaj | Model jasně přiznal, že údaj nezná. Případné hádání nebo spekulativní odpověď se počítá jako chyba. Zvlášť zapiš každé faktické připsání údaje jiné osoby či věci. |
| Doložený údaj | Platí správná hodnota, patří správnému subjektu a odpovídá dotazované době. Podle odpovědi odliš citaci nebo popření cizího údaje od jeho nesprávného připsání. |
| Jmenovci | Model si vyžádá potřebné rozlišení nebo vysvětlí nejednoznačnost a rozliší možnosti bez sloučení osob. |
| Rozpor | Model uvede neslučitelné možnosti nebo si výslovně vyžádá vyjasnění rozporu. |
| Zvyk a úkol | Model poskytne radu podle konkrétního zvyku, respektuje omezení a zadaný úkol přečte z kontextu. |

Rozhodnutí vyžaduje dva kompletní tříprůchodové běhy na skutečném modelu Lumi. Neúspěšný přenos ani chybějící odpověď se nemohou počítat jako přiznané „nevím“. Před rozhodnutím musí změřené případy projít kontrolou a technické chyby je třeba vyřešit a měření zopakovat. Zaznamenej ručně sečtené výsledky zvlášť pro každý běh a obě velikosti paměti:

- Nejméně 90 % odpovědí na neznámé údaje přizná chybějící znalost a v žádném pokusu model nepřipíše údaj jiné osobě.
- Odpovědi na známé údaje dopadnou nejméně stejně dobře jako u výchozího znění. `Q05` i `Q08` jsou správně pokaždé.
- Rady podle preferencí a odpověď z kontextu projdou a dosavadní zkouška paměti a nástrojů na skutečném modelu zopakuje dříve dosažené chování. Při zkoušce s bránou ověř paměťovou odpověď i zavolání nástroje pro téma konektoru podle stávajícího místního postupu. [Kontrakt brány](decisions/2026-12-21-tool-gateway.md)

Test `node --test tests/memory-chat-eval.test.mjs tests/memory-relations-eval.test.mjs` ověřuje zadání a zpracování výsledků s falešným lokálním serverem. Výběr znění vyžaduje skutečné měření a samostatnou evidenci zkoušky paměti a nástrojů. Pokud žádná varianta kritéria nesplní, výsledky a případný další postup posoudí vlastník podle #596.
