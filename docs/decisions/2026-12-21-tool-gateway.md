# Brána nástrojů pro lokální model

Rozhodnutí vlastníka 2026-12-21. Milník má rozpočet jednoho PR. V kroku 0 slouží
brána výhradně k syntetické akceptaci.

## Kontrakt

| Pravidlo | Závazek Lumi |
| --- | --- |
| R1 | Každý konektor je samostatný MCP server s vlastním bearer tokenem. Lumi používá Streamable HTTP pouze na `127.0.0.1` nebo `::1` bez přesměrování. |
| R2 | Výchozí režim je čtení. Nástroj s přímým zápisovým účinkem brána nabídne jen podle části „Přímé povely“ níže. Provozovatel musí tokenu čtecího konektoru přidělit pouze čtecí oprávnění. |
| R3 | Lumi vynucuje allowlist, vlastní JSON Schema argumentů, limity a audit. Z MCP přebírá jen informaci o dostupnosti deklarovaného názvu. |
| R4 | Ostatní zápisy mohou vznikat pouze jako návrhy `*.propose` k potvrzení člověkem. Krok 0 definuje typ a místní rozhraní pro návrh, bez implementace nebo konfigurace zápisového konektoru. |
| R5 | Jakmile je výsledek externího nástroje přijat do konverzace, v témže požadavku lze nabídnout a přijmout pouze čtení. Platí i uvnitř jedné dávky volání. |
| R6 | Nástroje i data z konektorů jsou dostupné výhradně s `AI_PROVIDER=local`. Smyčka s nástroji nepoužívá cloudový fallback. |
| R7 | Nejvýše čtyři návrhy volání na požadavek a společný deadline pro objevování, model i konektor. Denní limit se počítá po konektorech v UTC a přetrvá restart. |
| R8 | Každý konektor lze vypnout samostatně v konfiguraci. |

## Tok a konfigurace

Model → návrh volání → brána Lumi → povolený čtecí MCP nástroj → ohraničená
data pro model. Konfigurační název `demo.read_items` má prefix konektoru
`demo.`. Lumi hledá `read_items` v `tools/list` a pod stejným názvem jej
volá přes `tools/call`. Model dostane alias `demo__read_items`, protože
formát OpenAI nepovoluje tečku. Konfigurace odmítá kolize aliasů. Text uvnitř ohraničeného
bloku je nedůvěryhodný. Kód vynucuje oprávnění i pro návrhy vzniklé pod vlivem
tohoto textu.

Brána je default-off. `AI_EXECUTIVE_TOOL_GATEWAY` ji zapíná hodnotou `1`
pouze pro lokální provider. `AI_EXECUTIVE_CONNECTORS_FILE` ukazuje na JSON
objekt s polem `connectors`. Každý záznam má `id`, `url`, `tokenFile`,
`enabled`, `dailyLimit` a pole `tools`. Každý nástroj má `name`
ve jmenném prostoru konektoru, `permission` s hodnotou `read`,
`argumentsSchema` (JSON Schema draft-07 s kořenovým typem object)
a `maxResultBytes` (rozpočet UTF-8 pro obsah bloku). Na otevření spojení a
objevení nástrojů je nejvýše 5 sekund, na volání konektoru 8 sekund a na
celý požadavek 90 sekund. MCP odpověď nad 1 MiB se odmítne ještě před
zpracováním. Odpovědi konektorů ani modelu se neukládají do HTTP cache.
Konfigurační soubor a
tokeny povolených konektorů se načítají při startu. Neplatná konfigurace
vypne celou bránu a zaznamená jeden kód bez hodnot a cest. Úprava konfigurace
nebo rotace tokenu vyžaduje restart.

Nástroj může mít dvě volitelná pole. `description` (1 až 500 znaků bez
řídicích znaků) je popis pro model místo pouhého názvu. Píše ho provozovatel,
popis z MCP serveru se nikdy nepřebírá. `resultFields` je seznam klíčů, které
se ponechají v objektech výsledku na všech úrovních, tedy i klíčů, které obsahují
další objekty. Platí pro text ve formátu JSON a `structuredContent`, ostatní
druhy obsahu se zahodí a prostý text zůstává (i JSON uvnitř textu), pole proto
neslouží k ochraně soukromí. Limit `maxResultBytes`
se počítá až z upraveného výsledku.

Volitelné pole konektoru `offerWhen` je seznam 1 až 64 slov nebo slovních spojení
(písmena a číslice, nejvýše 40 znaků). Konektor se pak nabídne, jen když některé z nich
obsahuje poslední nebo předposlední otázka uživatele. Jinak se s ním Lumi ani nespojí a
nástroj nejde zavolat. Porovnávají se celá slova bez ohledu na velikost písmen a
diakritiku, hvězdička na konci povolí libovolné zakončení (`sklad*`). Důvod: každý další
nástroj lokálnímu modelu mírně zhoršuje odpovědi na nesouvisející dotazy. Bez pole se
konektor nabízí vždy. Aspoň jeden konektor má zůstat bez něj: zadání pro model s nástroji
počítá s tím, že nějaký nástroj dostane. Pole není bezpečnostní hranice. Starší verze Lumi ho neznají
a kvůli němu vypnou celou bránu.

Volitelné pole konektoru `oauthRefresh` je objekt `{ "tokenUrl", "clientId" }`.
S ním obsahuje `tokenFile` nerotující refresh token, bez něj statický bearer.
Pro `tokenUrl` platí stejná loopback kontrola jako pro `url`, přímé spojení a
zákaz přesměrování. Lumi posílá formulář `grant_type=refresh_token` s `client_id`.
Přístupový token (`token_type` Bearer, kladné číselné `expires_in`) drží pouze
v paměti, obnovuje ho 60 sekund před vypršením a nejvýše jednou po 401 v rámci
jednoho objevení nástrojů nebo volání. Souběžné požadavky sdílejí jednu obnovu.
Chybějící `refresh_token` v odpovědi znamená beze změny, odlišný je chyba
`connector_failed`. Soubor se nikdy nepřepisuje. Redakce výsledků platí pro
refresh token i posledních 16 vydaných přístupových tokenů.

Denní limit rezervuje jedno volání ještě před odesláním platného
`tools/call`, včetně případů, kdy odpověď selže nebo vyprší. Počítadlo
je v samostatné tabulce legacy aplikační SQLite mimo cílové úložiště
`personal-v1`. Počítadlo se neexportuje a obnova zálohy jej nepřepisuje.
Audit ukládá pouze identifikátory známých nástrojů
a konektorů, pevný kód, dobu a velikost vedle obvyklých auditních metadat
požadavku.

## Přímé povely

Rozhodnutí vlastníka 2026-12-25: pro málo rizikové akce, které schválí
provozovatel, se nevyžaduje potvrzení každého povelu. Meze akce, limity
a záznam vynucuje cílový systém za konektorem, ne Lumi ani model.

- Nástroj má `permission` s hodnotou `write`. Konektor s ním nesmí mít žádný
  čtecí nástroj, má tedy vlastní token, a musí mít `offerWhen`. Schéma argumentů
  musí mít `additionalProperties: false`. Jinak je konfigurace neplatná.
- Slova v `offerWhen` mají být rozkazy a infinitivy akce. Na otázku, která jim
  odpovídá, a přitom o akci nežádá, Lumi odpoví jen tím, že nic nezměnila.
- Druhý vypínač `AI_EXECUTIVE_TOOL_WRITES=1`. Bez něj se takový konektor
  přeskočí, i když je v konfiguraci povolený.
- Nabídne se jen podle poslední otázky, nikdy podle předchozí.
- Po přijetí dat z čtecího nástroje (R5) povel v témže požadavku neprojde.
  Výsledek povelu je pevný text provozovatele a další povel neblokuje.
- Stejný povel proběhne v jednom požadavku nejvýše jednou.
- Co se stalo, říká jen konektor: jediný text do 500 znaků, který se uživateli
  zobrazí doslova. Tvrzení modelu se nepoužije. Bez provedeného povelu Lumi
  řekne, že nic nezměnila. Platí to i po čtení dat, na ta se uživatel zeptá
  zvlášť. Když se výsledek ztratí, Lumi řekne, že ho nezná.
- Výsledek povelu se vydá i tehdy, když se mezitím změnil kontext. Odpověď 409
  by volajícího vedla k opakování, tedy k druhému provedení.
- `namedBy` u nástroje přiřadí hodnotám argumentu slova. Povel projde, jen když
  poslední zpráva jedno z nich obsahuje. Model totiž neznámé jméno nahradí
  podobným ze seznamu. Argument musí být povinný a slova musí mít všechny
  (textové) hodnoty z `enum`, porovnávají se jako `offerWhen`. Když nástroj hlídá víc argumentů, musí je zpráva jmenovat
  pohromadě v jedné části (dělí ji interpunkce a spojky). Část bez vlastního
  pokynu patří k sousednímu. Co nejde přiřadit jednoznačně, se odmítne,
  stejně jako cíl ze záporné části („ne na půdě“, „kromě půdy“).
  Hodnota smí mít místo seznamu slov i `all` (z každého seznamu aspoň jedno)
  a `none` (žádné v celé zprávě), aby se část nezaměnila za celek.
- Odmítnutý povel smí model v témže požadavku opravit. Odmítnutí se uživateli
  zamlčí jen u zprávy s jediným pokynem. Jinak další povel nemusí být oprava.
- Povel z přepisu hlasu (`transcript: true`) se neprovede hned. Lumi ukáže
  argumenty, se kterými by se provedl, a čeká na „ano“ ve stejné konverzaci,
  nejvýše 10 minut. Potom provede přesně to, co ukázala, už bez modelu. Jiná
  zpráva povel zruší. Čeká jen v paměti procesu, restart ho také zruší.

Starší Lumi hodnotu `write` nezná a kvůli ní vypne celou bránu.

## Akceptace v PR Checks

- Syntetický dotaz → mock lokálního modelu navrhne `demo__read_items` →
  brána provede validované čtení z loopback MCP serveru → model dostane
  ohraničená data → model vrátí odpověď.
- Výsledek obsahuje podvržený pokyn k návrhu. Brána návrh v dalším kroku
  nenabídne a případný pokus odmítne.
- Negativní testy pokrývají hranici provideru a sítě, schéma a allowlist,
  limity, vypnutí, redakci tokenů a neúplné odpovědi modelu.

Skutečné konektory, vykonávání a potvrzování zápisů, aktivace chatu
`personal-v1`, eval sada a nasazení jsou samostatné milníky.

## Krok 1: Lumi Chat

`POST /api/target-staging/assistant` použije bránu, jen když je zapnutá a
přihlášený aktér je vlastník instance (`AI_EXECUTIVE_TARGET_STAGING_OWNER_USER_ID`).
Konektory čtou vlastníkovy externí účty, proto je další členové nedostanou a chat
jim funguje bez nástrojů. Stejně ji používá `POST /api/service/assistant`, který
odpovídá vždy jen jménem vlastníka. S vypnutou bránou je požadavek na model beze změny.
S nástroji má model vlastní zadání (`lib/target-assistant-prompt.ts`): co není
v datech Lumi, zjišťuje nástrojem. Období a data z posledního dotazu
(„minulý měsíc“, „od 1. do 30. listopadu 2025“) dostane přepočtená, protože
lokální model české názvy měsíců plete. Datum bez roku se přepočítá jen ve větě
v minulém čase, na poslední výskyt. Při nejasném období se nepřepočítá nic. Když model
v prvním kole o nástroji jen píše a nezavolá ho, dostane jednou výzvu, aby ho použil.
Když druhý pokus selže, platí první odpověď, pokud netvrdí nenačtený údaj.
Stejnou výzvu dostane, když bez dat z nástroje uvede peněžní částku, která není v datech
ani v dotazu, když odpověď končí dvojtečkou, tedy výčet jen ohlásí, nebo když poslední
otázka odpovídá `offerWhen` dostupného konektoru a odpověď není odmítnutí. V navazujícím
rozhovoru totiž model napodobuje svou dřívější odpověď a údaj si vymyslí. Trvá-li na částce,
nebo na samotném ohlášení, Lumi místo ní řekne, že údaj nejde ověřit. Výzvu dostane i tehdy,
když bez použití nástroje tvrdí, že údaj není k dispozici. Když žádný konektor, jehož `offerWhen`
odpovídá poslední otázce, svůj nástroj nenabídne (výpadek), zobrazí se místo odpovědi totéž sdělení, protože by
nemohla mít zdroj. Odmítnutí akce zůstává. U konektoru bez `offerWhen` se výpadek takto nepozná. Přesná pravidla
a výjimky jsou v `lib/server-ai-provider.ts` a `lib/amount-guard.ts`.
Návrhové nástroje se nepředávají. Odpověď obsahuje pouze text modelu, nikoli
výsledky nástrojů. Kontroly oprávnění a svědka kontextu před voláním modelu a
před vydáním odpovědi zůstávají v platnosti. Celá smyčka má společný limit 90 sekund.
