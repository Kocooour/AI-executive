# Lumi V2 local fonts

Unmodified WOFF2 binaries from [Fontsource font-files at 5a72889057f592bb0659629e38337359f94d53b2](https://github.com/fontsource/font-files/tree/5a72889057f592bb0659629e38337359f94d53b2). Figtree variable normal 300–900; Source Serif 4 normal 400. Latin and Latin-ext subsets, including Czech. Original license files bundled here; no runtime font CDN, build-time download, dependency or font conversion. CSS unicode ranges are copied from the upstream package, with only local URL/family/format adjustments and removal of unused non-Latin faces and WOFF fallbacks.

| Asset | Bytes | Upstream and local Git blob SHA-1 |
| --- | ---: | --- |
| [figtree-latin-ext-wght-normal.woff2](https://github.com/fontsource/font-files/blob/5a72889057f592bb0659629e38337359f94d53b2/fonts/variable/figtree/files/figtree-latin-ext-wght-normal.woff2) | 10280 | `a8a112383ac0345ddab6d8373e5cc6a5a0213bb3` |
| [figtree-latin-wght-normal.woff2](https://github.com/fontsource/font-files/blob/5a72889057f592bb0659629e38337359f94d53b2/fonts/variable/figtree/files/figtree-latin-wght-normal.woff2) | 20156 | `05ce657de89207cf12c6a6457c4a1c83ea520626` |
| [source-serif-4-latin-ext-400-normal.woff2](https://github.com/fontsource/font-files/blob/5a72889057f592bb0659629e38337359f94d53b2/fonts/google/source-serif-4/files/source-serif-4-latin-ext-400-normal.woff2) | 17844 | `b267d6d347e71f678f374b36ee9b6b84c0c5c77c` |
| [source-serif-4-latin-400-normal.woff2](https://github.com/fontsource/font-files/blob/5a72889057f592bb0659629e38337359f94d53b2/fonts/google/source-serif-4/files/source-serif-4-latin-400-normal.woff2) | 20088 | `e8c6f71d1b291f87020cea6c07cdb21d00fcd844` |

The upstream Git blob hash identifies the exact bytes with the Git blob header; it is not a SHA-256 checksum. Local assets are verified against these upstream Git object IDs.

## Updating a font

The service worker serves these fonts cache-first under file names without a content hash. When a font file is replaced, bump `CACHE` in `public/sw.js`; otherwise installed clients keep the old file.
