# Which properties appear on the site?

A generated `.generated/sheet-listings.json` selects the entire public catalogue. An omitted property stays out of the home page, collection, property pages, tours and media. An empty selection means **no properties**; the publishing pipeline must separately approve any withdrawal before upload.

## Site handoff (version 1)

- `authored`: IDs of selected editorial listings. Each must already pass its own release checks. Neither a checkbox nor a data change can override a blocker.
- `authoredFacts`: for each of those IDs, exactly `availability`, `price`, `area`, `rooms` and `energy`. They replace the authored facts, also where the text repeats them; the route, the rest of the text, the photographs and the tour do not change.
- `listings`: generated public listings, each with a unique identity and 5–15 photos. Their WebP variants come from `AP_SHEET_MEDIA_DIR/<publicId>/`, not the source tree. No tour is required for these entries.

Unknown authored IDs, duplicate selections, collisions with drafts or incomplete generated media stop validation. Keep the handoff and photo directory together, outside version control. The site consumes public fields only; the upstream reader checks the checkbox, availability and certificate, and must never include raw rows or Drive links.

The site publishes the same shape at `/inmuebles/publicadas.json`, built from the pages. The [next office run](office-publication.md#state-between-runs) reads it back.

## Local checks

Run `bun test src/lib/generated-intake.test.ts` and `bun run validate:listings`. Set `AP_SHEET_MEDIA_DIR` to the corresponding photo directory when testing a generated catalogue. Without a handoff, the validators check the original authored baseline in `scripts/approved-listings.ts`. That fallback is for local fixtures, not a substitute for a fresh Sheet read during publication.

An explicit draft preview still includes eligible drafts and their notices. Never upload preview output.
