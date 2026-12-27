# Archiv pro ztrátu celého serveru

`scripts/offsite-archive.mjs` vytvoří výpis obsahu Lumi a po ztrátě serveru ho nahraje do **nové** instalace. Směr schválil vlastník 27. 12. 2026. Navazuje na [rozhodnutí z 27. 11. 2026, část 4b](decisions/2026-11-22-family-document-archive.md) a na požadavky MIG-03 z [#521](https://github.com/Kocooour/AI-executive/issues/521).

## Proč jen obsah

Stará databáze, žurnál, svědek a consent fence spolu mohou souhlasit a přesto vrátit přístup nebo souhlas, který byl mezitím odvolán. Archiv proto není úložiště. Neobsahuje relace, zařízení, souhlasy, příjmové záznamy ani bezpečnostní historii a obnova vždy založí nové úložiště s novou `restoreGeneration`. Nezávislá kotva mimo server tím pro jediného vlastníka není potřeba.

| V archivu | Není v archivu |
| --- | --- |
| prostory, projekty, úkoly včetně termínů a stavu, poznámky, osobní plán, Někdy | relace, passkeys, zařízení pro push, souhlasy s AI, účtenky příkazů, audit, tombstony |
| starší databáze podle `lib/backup-scope.ts` | účty kalendáře a pošty, adresy kalendářů a stažené hlavičky pošty (ani zašifrované údaje) |
| | odložená a skrytá upozornění, nastavení upozornění |

Každá tabulka a sloupec cílového schématu musí být v `lib/offsite-archive.ts` zařazené, jinak selže `tests/offsite-archive.test.mjs`. Když se změní, co se přenáší, zvýší se `OFFSITE_VERSION`. Import jinou verzi odmítne, proto se archiv obnovuje verzí Lumi, která ho vytvořila, nebo novější se stejnou `OFFSITE_VERSION`.

## Vytvoření

Pod účtem, kterému data patří. Server může běžet.

```sh
node scripts/offsite-archive.mjs export --target <úložiště> --legacy <data>/store.sqlite --out <nová složka> [--local-copy <nový soubor>]
```

Vznikne `manifest.json` (počty, velikosti, SHA-256), `target.json` a `legacy.sqlite`. **Archiv není zašifrovaný.** Před odesláním mimo server ho musí provozovatel zašifrovat a nezašifrovanou složku smazat.

`--local-copy` navíc uloží úplnou ověřenou kopii `lumi-target.sqlite` pro běžnou obnovu nástrojem `target-staging-restore.mjs`. Obsahuje i údaje o relacích, proto nesmí opustit server.

Export odmítne úložiště s více uživateli nebo se sdílenou Oblastí. Před R5 je nutné archiv rozšířit o členství.

## Obnova po ztrátě serveru

1. Nainstalovat Lumi na nový server s **novým** `AI_EXECUTIVE_SESSION_SECRET` a dalšími tajnými klíči. Službu nespouštět.
2. Dešifrovat archiv a nahrát ho. Obě cílové složky nesmějí existovat:
   ```sh
   node scripts/offsite-archive.mjs import --archive <složka> --target <nové úložiště> --data-dir <nová složka dat>
   ```
   Nástroj porovná nové úložiště s archivem a vypíše počty a nastavení pro prostředí služby.
3. Založit nový záznam odvolaných relací ([OWNER-SESSION-REVOCATION.md](OWNER-SESSION-REVOCATION.md)) a nový consent fence ([DEPLOY.md](../deployment/DEPLOY.md)). Staré kopie se nepoužijí.
4. Spustit službu, znovu přihlásit zařízení, připojit účty a rozhodnout o souhlasu s AI.
5. Smazat dešifrovaný archiv.

Při chybě nástroj odstraní jen to, co sám založil.
