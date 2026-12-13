# Sheet status (office self-service, office checks)

The office keeps the inventory in a Google Sheet (tab `Hoja 1`, row 1 = headers, one property per row).
`scripts/sheet-status/run.ts` reads that Sheet and Google Drive with a service account, decides for every
property row what is still missing before it could be published, and, only when asked, writes a short
Spanish status into `Estado / Respuesta web`.

**The status command publishes nothing.** Production uses the separate [office pipeline](office-publication.md).
When office publication is enabled, the standalone status workflow is read-only so it cannot overwrite publication results.

## Columns

Headers are matched after trimming spaces (the real header is ` Link Actempus`, with a leading space). The run
stops (non-zero exit, nothing written) if a required header is missing, or if any header it reads appears twice.

| Purpose | Headers |
|---|---|
| Inventory | `DIRECCIÓN`, `BARRIO`, `VALOR`, `MT2`, `HABITACIONES`, `BAÑOS`, `Link Actempus` |
| Office controls | `Publicar en web` (checkbox), `Disponibilidad`, `Calificación energética`, `Consumo (kWh/m² año)`, `Emisiones (kg CO₂/m² año)`, `Certificado energético (enlace)`, `Carpeta fotos web (enlace)` |
| Identity | `URL FINAL` |
| Optional (absent column = no data) | `Planta`, `Ascensor`, `Terraza`, `Garage`, `Trastero`, `Orientacion`, `Porteria`, `Aire acondicionado`, `Calefaccion`, `Contacto` |
| Output (the only column written) | `Estado / Respuesta web` |

A property row is a row with a non-empty `Link Actempus`. `Disponibilidad` is required, but publication and
availability stay decoupled: `Vendido` is shown as sold and never withdraws a page; only the checkbox does.

`DIRECCIÓN` is checked but never published. `IBI`, `COMUNIDAD` and the certificate link are never read into the
site data.

## Rules

| Code | Requirement | Label in the status |
|---|---|---|
| `address` | `DIRECCIÓN` not empty | dirección |
| `neighborhood` | `BARRIO` not empty | barrio |
| `neighborhood_unknown` | `BARRIO` is in the barrio table below | barrio no reconocido |
| `availability` | `Disponibilidad` is Disponible, Reservado or Vendido | disponibilidad |
| `price` | `VALOR` is a number > 0 | precio |
| `area` | `MT2` is a number > 0 | metros |
| `rooms` | `HABITACIONES` is a number ≥ 0 | habitaciones |
| `bathrooms` | `BAÑOS` is a number ≥ 1 | baños |
| `energy_rating` | `Calificación energética` is A–G | calificación energética |
| `energy_consumption` | `Consumo` is a number ≥ 0 | consumo |
| `energy_emissions` | `Emisiones` is a number ≥ 0 | emisiones |
| `certificate` | a Drive file link (not a folder, not in the trash) | certificado |
| `certificate_no_access` | Drive answers 404/403 for that file | certificado sin acceso |
| `photos_folder` | a Drive folder link (not in the trash) | carpeta de fotos |
| `photos_folder_no_access` | Drive answers 404/403 for that folder | carpeta de fotos sin acceso |
| `photos` | at least 5 JPEG/PNG/WebP/HEIC/HEIF images directly inside the folder | fotos (N de 5) |
| `listing_id` | `URL FINAL` holds a page id, or `Link Actempus` ends in a UUID | Link Actempus válido |
| `duplicate_id` | no other row resolves to the same id or URL | identificador único (otra fila usa el mismo) |
| `route_collision` | no authored listing already uses that URL | URL FINAL única (ya la usa otra ficha) |

**Authored listings.** When a row resolves to a listing already written in `src/data/listings` (for example
`ap-l8v3`), the authored data counts: energy (rating, consumption, emissions) and photos are not required in the
Sheet if the authored listing has them. The certificate link and `Disponibilidad` are still required. The
authored content is kept; the Sheet controls publication and availability, not its price or copy.

Barrio table (matched ignoring case, spaces and the dash style):

| `BARRIO` | Neighborhood shown | District |
|---|---|---|
| Ibiza | Ibiza | Retiro |
| Salamanca | Barrio de Salamanca | Salamanca |
| Salamanca - Lista / Goya / Guindalera | Lista / Goya / Guindalera | Salamanca |
| Goya - Recoletos | Barrio de Salamanca | Salamanca |

`Goya - Recoletos` names two barrios, so only the district-wide name is certain. Anything else blocks the row.
Numbers are read unformatted, so a price typed as text (`250.000 €`) counts as missing.

Accepted Drive links: `https://drive.google.com/file/d/<id>/...`, `https://drive.google.com/open?id=<id>`,
`https://drive.google.com/drive/folders/<id>`, `https://drive.google.com/drive/u/0/folders/<id>`, or a bare id.

Status texts:

| `Publicar en web` | Complete | Status |
|---|---|---|
| checked | yes | Lista para publicar. La publicación automática aún no está activa. |
| checked | no | No puede salir en la web: falta <labels>. |
| unchecked | yes | Lista. Marca «Publicar en web» para que salga. |
| unchecked | no | Para publicar falta: <labels>. |

## Safety

- Dry run by default. `--write` is required to change the Sheet.
- Before writing, the header row and the `Link Actempus` column are read again; if they changed, nothing is written.
- Only cells whose value differs are written, in one request, with a single attempt. A rejected write says
  nothing was written; a 5xx, timeout or network error says the outcome is uncertain.
- The repository and its Actions logs are public: the output contains only counts, row numbers and codes.
  Never add cell values, links, ids or response bodies to the output.

## Secrets

| Name | Content |
|---|---|
| `GOOGLE_SERVICE_ACCOUNT_JSON` | the service account key JSON (Editor on the Sheet, read-only on Drive) |
| `AP_SHEET_ID` | the spreadsheet id |

## Run locally (dry run)

```bash
GOOGLE_SERVICE_ACCOUNT_FILE=/path/to/key.json AP_SHEET_ID=<sheet id> bun run sheet-status
bun run test:sheet-status
```

Add `-- --write` only when you mean to change the Sheet.

## Run in GitHub Actions

Actions → **Sheet status (office listings)** → Run workflow. Leave `write` unticked for a dry run; tick it to
write the statuses. The workflow has no schedule and installs no dependencies (Node built-ins only).

## Photos from Drive (phase 3)

`scripts/sheet-status/photos.ts` turns a listing's Drive photo folder into the web photos. It writes WebP files
into an output folder and returns an in-memory manifest for the publish step. **It publishes nothing** and does
not touch `src/assets`.

What the office controls, through the folder alone:

| Rule | Behaviour |
|---|---|
| Which files count | JPEG, PNG, WebP, HEIC and HEIF directly inside the folder, not in the trash (the same rule as the "fotos (N de 5)" check). Subfolders are ignored. |
| Cover | The file whose name starts with `principal` (any capitalisation, e.g. `Principal salón.jpg`). If there are several, the first by name. With none, the first file by name. |
| Order | By file name, numbers read as numbers: `IMG_2` comes before `IMG_10`. |
| Limit | At most 15 photos, counted with the cover first. Files after the 15th are ignored. |
| Too large | Files above 50 MB are skipped, without replacing them with the 16th. |
| Skipped files | A file the service account cannot open, or that is not a readable image, is skipped; the remaining photos keep their order. |

Each photo becomes `foto-a` … `foto-o` by position (never the Drive name, which can contain the address), in two
sizes: `foto-x-large.webp` (longest side 1800 px) and `foto-x-compact.webp` (longest side 800 px), never enlarged, so a
portrait photo is never heavier than a landscape one. Rotation from
the camera is applied, the colours are converted to sRGB and all metadata (EXIF, GPS, XMP) is removed. WebP
quality 72.

Whether there are enough photos to publish (5) is decided by the rules above, not here: the step only reports
how many it produced and how many it skipped, by reason (`no_access`, `decode_failed`, `too_large`).

Run it locally against one folder (the same credentials as above; `AP_SHEET_ID` must be set even though the
Sheet is not read). The output folder must not exist yet or be empty, and must be outside `src/assets`,
because `scripts/optimize_media.py` would adopt files placed there:

```bash
GOOGLE_SERVICE_ACCOUNT_FILE=/path/to/key.json AP_SHEET_ID=<sheet id> \
  bun scripts/sheet-status/photos.ts --folder <Drive folder link or id> --out /tmp/ap-photos
```

The output lists counts, where the cover came from, and the size of every produced file. It never prints file
names, Drive ids or links.

Known limitation: HEIC/HEIF photos are decoded with `heic-decode` (libheif compiled to WebAssembly), which drops
the photo's colour profile. iPhone photos in Display P3 are read as sRGB and look slightly less saturated than
on the phone. JPEG, PNG and WebP keep their profile and are converted to sRGB correctly.

## Publish build (phase 4a)

`scripts/sheet-status/publish-build.ts` turns the checked, complete rows into the data the site builds from.
**It deploys nothing and writes nothing to the Sheet.**

```bash
GOOGLE_SERVICE_ACCOUNT_FILE=/path/to/key.json AP_SHEET_ID=<sheet id> bun run sheet-publish-build -- --diff-only
GOOGLE_SERVICE_ACCOUNT_FILE=/path/to/key.json AP_SHEET_ID=<sheet id> AP_SHEET_MEDIA_DIR=.generated/sheet-media \
  bun run sheet-publish-build
AP_SHEET_MEDIA_DIR=.generated/sheet-media bun run astro build
```

| Env var | Meaning |
|---|---|
| `GOOGLE_SERVICE_ACCOUNT_JSON` / `GOOGLE_SERVICE_ACCOUNT_FILE`, `AP_SHEET_ID` | as above |
| `AP_SHEET_MEDIA_DIR` | folder for the Sheet photos (`<dir>/<publicId>/foto-a-large.webp` …). Required for a full run and for any site build while the listings file exists. Must not be inside `src/assets` or contain the repository, and must be absent, empty, or hold only `ap-…` folders from a previous run (each run replaces it whole). `.generated/sheet-media` is gitignored. |

What it does:

1. Reads the Sheet and Drive exactly like the status run, with the same rules.
2. For every checked, complete row that is not an authored listing, produces its photos (phase 3 rules) into a
   staging folder. A row with fewer than 5 usable photos is dropped (`photos_produced`).
3. Prints the diff against the protected baseline (`approved-listings.ts` ∩ ready authored listings):
   `publish (new)`, `keep`, `WITHDRAW <id>: <reason>` (or `withdraw: none`), and `authored, not ready` for rows
   that point at an authored draft.
4. Swaps the staging folder into `AP_SHEET_MEDIA_DIR` and writes `.generated/sheet-listings.json`
   (`{ version: 1, listings, authored, authoredAvailability }`). Any Sheet or Drive error (auth, quota, 5xx, network) stops the run
   before step 4. This standalone preparation tool can generate an empty selection; never upload it directly.

`--diff-only` stops after step 3 without downloading photos or writing anything; use it before any cutover to
confirm `withdraw: none`.

Row to page:

| Page field | Source |
|---|---|
| id and URL | the `ap-…` id and route in `URL FINAL` when present, reused exactly; otherwise `ap-` + the first 6 hex characters of sha256(the UUID at the end of `Link Actempus`) and `<barrio>-<district>-madrid-<id>` |
| place | the barrio table; never the raw cell |
| price, area, rooms, energy, availability | `VALOR`, `MT2`, `HABITACIONES`, `BAÑOS`, energy columns, `Disponibilidad` |
| constants | sale, apartment, Madrid, supplier Arctempus, area type unspecified, location precision neighborhood |
| features | yes-like values (`Sí`, `si`, `x`, checkbox) in Ascensor, Terraza, Garage, Trastero, Porteria, Aire acondicionado, Calefaccion; `Planta` reduced to the floor (`3º D` → `3ª`, door dropped); `Orientacion` only when every word is exterior/interior or a compass point. Anything else is left out. |
| texts and photo `alt` | templated from those facts; no claims beyond them |
| photo scene | `circulation` for every photo, so the gallery shows one neutral "Recorrido" label instead of unchecked room names |
| contact | the Alfaro & Partners team, or a known contact when `Contacto` names one (list in `scripts/sheet-status/listing.ts`) |

When the file exists, [the Sheet catalogue](sheet-catalogue.md) selects the complete public set. Validators
check that selection and its photos, and reject collisions and invalid drafts. Without the handoff the
original authored fixtures apply. The protected baseline alone does not detect previous Sheet additions:
the uploader also checks actual remote routes before the first write.

## Size guard

```bash
bun run size-guard          # checks dist/
bun run size-guard -- out/  # any build folder
```

Sums every file in the folder (symlinks are not followed), prints the total and the five largest top-level
entries, and exits 1 above 45 MiB (47,185,920 bytes; IONOS gives 50 MB). The office workflow runs it in
`deploy-ionos.yml` right after `bun run build:ionos` and before the site upload, so an oversized build fails
the whole run and nothing reaches IONOS.

