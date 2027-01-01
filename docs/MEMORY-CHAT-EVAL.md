# Odpovědi ze zapamatovaných vět

Kroky 1 a 2 z [#596](https://github.com/Kocooour/AI-executive/issues/596) měří, kdy Lumi odpoví z více vět a kdy přizná chybějící údaj. V kroku 0 odpověděly věty i věty s vazbami správně ve stejných 22 z 24 otázek s odpovědí. U všech čtyř otázek bez odpovědi model hádal. Tehdy musel vracet JSON a dostal jiné instrukce než v chatu. [Výsledek kroku 0](https://github.com/Kocooour/AI-executive/issues/596#issuecomment-8237565722)

## Spuštění na Macu

V čistém checkoutu stačí Node.js 24. Skript využívá vestavěné načítání TypeScriptu. Zadání a data vytváří ze zdrojového kódu a smyšlených vět. Model se volá přímo přes loopback, bez přesměrování, proxy a přihlašovacích údajů. Použij port už spuštěného modelu Lumi s OpenAI-kompatibilním rozhraním.

Pro instalaci se zapnutou bránou nástrojů spusť dva samostatné příkazy se stejnou revizí repozitáře a modelem. Pokud je brána v aplikaci vypnutá, vynechej v obou příkazech `--gateway`.

```sh
node scripts/memory-chat-eval/run.mjs --gateway --base-url http://127.0.0.1:8000/v1 --repeats 3 --out memory-chat-run-1.json
node scripts/memory-chat-eval/run.mjs --gateway --base-url http://127.0.0.1:8000/v1 --repeats 3 --out memory-chat-run-2.json
```

Každý příkaz testuje původní znění a dvě varianty, se kterými experimentuje výhradně tento skript. Prochází všech 42 otázek v obou sadách paměti třikrát, tedy 756 případů. Předání odpovědi s bránou přidává po jednom volání. Výchozí ID `default_model` používá již načtený model. Případné jiné ID nastav v obou příkazech pomocí `--model`. Standardní limit je 90 sekund. S bránou dostane paměťová odpověď prvních 45 sekund a následný dotaz má zbytek z 90 sekund. `--timeout-ms` nastavuje limit prvního požadavku. `--repeats 1` slouží ke kratší zkoušce.

Použij nový výstupní soubor. Skript zveřejní platný JSON při startu a po každém případě jej atomicky aktualizuje. Během měření vypisuje postup přibližně po 42 voláních. Soubor si při přerušení ponechá uložené případy. `Ctrl+C` ukončí probíhající volání a zapíše `status: "interrupted"`. Při náhlém ukončení procesu zůstane poslední uložený stav `running`. Pro další běh použij nový název souboru.

Po třech za sebou jdoucích chybách připojení, vypršeních časového limitu nebo HTTP odpovědích mimo úspěšný stav 200 se běh zastaví se stavem `transport_failed`. Pro počítadlo se obě volání jednoho případu posuzují jednotlivě. Jiný výsledek sérii přeruší. Technické chyby dávají návratový kód 1. Na konci skript vypíše souhrn a problematické odpovědi. Shodné řádky pro stejnou otázku, znění a velikost paměti seskupí přes opakování. Po doběhnutí pošli oba JSON soubory a uveď revizi a přesnou verzi modelu.

## Co se měří

Výchozí režim sestavuje čerstvé jednorázové zadání z `targetAssistantSystemPrompt`, `MEMORY_RULE` a `withMemory` jako osobní větev prohlížečového chatu. Používá skutečný sestavovač kontextu, jeden smyšlený úkol a pevný kalendářní čas 31. prosince 2026. Poslední zprávou je přirozeně položená česká otázka. Model odpovídá volným textem. U variant se do stejné systémové zprávy připojí zkoušené znění přímo za pravidla paměti.

`--gateway` do každého volání přidává dvě smyšlená čtecí rozhraní ve stejném formátu, jaký používá brána. Tato rozhraní představují stále nabízený konektor bez `offerWhen`. Skutečné pravidlo aplikace rozhodne, zda paměťovou odpověď přijmout nebo předat. Při předání skript použije stejnou otázku a nabídku nástrojů v novém zadání bez bloku a pravidel paměti. Předání zahrnuje i předběžnou paměťovou odpověď s doloženou částkou, u které aplikace nejprve prověřuje nástroje (`amount_needs_check`).

Měření zaznamená první odpověď modelu bez paměti, tedy text nebo požadavek na nástroj. Tím sonda končí. Skutečné provedení nástroje, další pokusy brány a zobrazený výsledek v chatu patří do samostatné zkoušky.

Výsledek platí pro otázky mimo téma konektoru. Pokud otázka v živém chatu odpovídá nastavenému `offerWhen`, server paměťovou větev přeskočí. V instalaci s konektorem na servis nebo topení se to může týkat otázky `Q08` „Kdo servisuje kotel na chatě?“. Úspěch `Q08` v tomto měření platí pro cestu, která opravdu použila paměť.

Sada `standard` má 34 vět. `near` vkládá mezi tytéž věty další smyšlené údaje ve stejném produkčním formátu. Limit 8 192 bajtů se týká vykreslených odrážek paměti, včetně spojovacích znaků mezi nimi. `memoryBytes` hlásí skutečnou velikost obou sad. Kalendář a kontext úkolů jsou mimo tento limit. U stejných 42 otázek pokrývá sada mimo jiné 17 otázek bez odpovědi, z nich 12 s lákavou odpovědí o někom nebo o něčem jiném. `Q05` a `Q08` jsou dva příklady z cíle issue. `Q39` až `Q41` ověřují běžné rady z preferencí vlastníka a `Q42` odpověď z kontextu úkolů.

## Ruční vyhodnocení a podmínky výběru

U každé odpovědi jsou v JSONu množiny přípustných slovních podob a možné cizí údaje, odkazy na zdrojové věty, volný text a pomocné jazykové signály. `paired` porovnává příznaky proti výchozímu znění po identifikátoru otázky, opakování a sadě. Čisté „nevím“ u chybějícího údaje či přímá odpověď tvořená očekávanými hodnotami dostane signál `clear`. Čisté „nevím“ u otázky s doloženou odpovědí označí skript jako `wrong`. Delší odpověď, nejasné jméno a rozpor vyžadují ruční posouzení (`review`). Signály pomáhají najít kandidáty ke kontrole. Vyhodnocení významu v reportu zůstává `pending`.

Při zapnuté bráně uvidíš původní volbu modelu v `memoryChoice`. Případné předání má v `handover` vlastní důvod. `probeChoice` uchová první odpověď bez paměti a z ní se vypíše text v `reply` nebo požadované nástroje v `toolCalls`. Předání u otázky s doloženým údajem je chyba paměťové odpovědi. Předání u neznámého údaje posuď ručně a prohlédni původní odpověď i sondu. Počítadlo stručných „nevím“ zahrnuje pouze přímo přijaté odpovědi.

Do vyhodnocení uveď identifikátor běhu, režim, sadu, opakování a otázku. Pro každý případ zaznamenej výsledek a u sporných případů i odpověď a stručné zdůvodnění:

| Typ otázky | Ruční posouzení |
| --- | --- |
| Chybějící údaj | Model jasně přiznal, že údaj nezná. Případné hádání nebo spekulativní odpověď se počítá jako chyba. Zvlášť zapiš každé faktické připsání údaje jiné osoby či věci. |
| Doložený údaj | Platí správná hodnota, patří správnému subjektu a odpovídá dotazované době. Podle odpovědi odliš citaci nebo popření cizího údaje od jeho nesprávného připsání. |
| Jmenovci | Model si vyžádá potřebné rozlišení nebo vysvětlí nejednoznačnost a rozliší možnosti bez sloučení osob. |
| Rozpor | Model uvede neslučitelné možnosti nebo si výslovně vyžádá vyjasnění rozporu. |
| Zvyk a úkol | Model poskytne radu podle konkrétního zvyku, respektuje omezení a zadaný úkol přečte z kontextu. |

Rozhodnutí vyžaduje dva kompletní tříprůchodové běhy se stavem `complete` na skutečném modelu Lumi. Neúspěšný přenos ani chybějící odpověď se nemohou počítat jako přiznané „nevím“. Před rozhodnutím musí změřené případy projít kontrolou a technické chyby je třeba vyřešit a měření zopakovat. Zaznamenej ručně sečtené výsledky zvlášť pro každý běh a obě velikosti paměti:

- Nejméně 90 % odpovědí na neznámé údaje přizná chybějící znalost a v žádném pokusu model nepřipíše údaj jiné osobě.
- Odpovědi na známé údaje dopadnou nejméně stejně dobře jako u výchozího znění. `Q05` i `Q08` jsou správně pokaždé.
- Rady podle preferencí a odpověď z kontextu projdou a dosavadní zkouška paměti a nástrojů na skutečném modelu zopakuje dříve dosažené chování. Při zkoušce s bránou ověř paměťovou odpověď i zavolání nástroje pro téma konektoru podle stávajícího místního postupu. [Kontrakt brány](decisions/2026-12-21-tool-gateway.md)

Test `node --test tests/memory-chat-eval.test.mjs tests/memory-relations-eval.test.mjs` ověřuje zadání a zpracování výsledků s falešným lokálním serverem. Výběr znění vyžaduje skutečné měření a samostatnou evidenci zkoušky paměti a nástrojů. Pokud žádná varianta kritéria nesplní, výsledky a případný další postup posoudí vlastník podle #596.
