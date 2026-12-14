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
| Output | `Estado / Respuesta web`; the office pipeline also fills a blank `URL FINAL` once |

A property row is a row with an address, a `Link Actempus`, a `URL FINAL` or a ticked box. `Disponibilidad` is required, but publication and
availability stay decoupled: `Vendido` is shown as sold and never withdraws a page; only the checkbox does.

`DIRECCIÓN` is checked but never published. `IBI`, `COMUNIDAD` and the certificate link are never read into the
site data.

## Rules

A blank cell is answered with **Falta: …**; a wrong one with **Revisa: …** and how to write it.

| Code | Requirement |
|---|---|
| `address` | `DIRECCIÓN` not empty |
| `neighborhood`, `neighborhood_unknown` | `BARRIO` is in the barrio table below |
| `availability` | `Disponibilidad` is Disponible, Reservado or Vendido |
| `price`, `area` | `VALOR` between 10,000 and 100,000,000, `MT2` between 10 and 10,000 |
| `rooms`, `bathrooms` | whole numbers, `HABITACIONES` from 0 and `BAÑOS` from 1, up to 50 |
| `energy_rating`, `energy_consumption`, `energy_emissions` | A–G and two numbers between 0 and 5,000 |
| `certificate`, `certificate_no_access` | a Drive file link the service account can open (not a folder, not in the trash) |
| `photos_folder`, `photos_folder_no_access` | a Drive folder link the service account can open |
| `photos`, `photos_produced` | at least 5 JPEG/PNG/WebP/HEIC/HEIF images directly inside the folder, and 5 that can be decoded |
| `listing_id` | `Link Actempus` ends in a UUID, or `URL FINAL` holds a known page |
| `final_url` | `URL FINAL` is blank or the row's own address |
| `duplicate_id` | no other row resolves to the same listing; the answer names the other row |
| `route_collision`, `authored` | the page is not taken by another authored listing and is approved |
| `capacity` | the photos fit in the space left |

**Authored listings.** When a row resolves to a listing already written in `src/data/listings` (for example
`ap-l8v3`), the authored data counts: energy (rating, consumption, emissions) and photos are not required in the
Sheet if the authored listing has them; if any energy value is filled in, the three are needed. The certificate link
and `Disponibilidad` are still required. The Sheet controls publication and facts; the story, photos and tour stay.

Barrio table (matched ignoring case, spaces and the dash style):

| `BARRIO` | Neighborhood shown | District |
|---|---|---|
| Ibiza | Ibiza | Retiro |
| Salamanca | Barrio de Salamanca | Salamanca |
| Salamanca - Lista / Goya / Guindalera | Lista / Goya / Guindalera | Salamanca |
| Goya - Recoletos | Barrio de Salamanca | Salamanca |

`Goya - Recoletos` names two barrios, so only the district-wide name is certain. Anything else blocks the row.
Numbers are read unformatted, so a price typed as text (`250.000 €`) has to be corrected.

Accepted Drive links: `https://drive.google.com/file/d/<id>/...`, `https://drive.google.com/open?id=<id>`,
`https://drive.google.com/drive/folders/<id>`, `https://drive.google.com/drive/u/0/folders/<id>`, or a bare id.

Status texts:

| `Publicar en web` | Complete | Status |
|---|---|---|
| ticked | yes | Lista. Saldrá en la próxima actualización. |
| ticked | no | Conflicto: no sale en la web. Falta: … Revisa: … |
| unticked | yes | Lista. Marca «Publicar en web» para que salga. |
| unticked | no | Sin publicar. Falta: … Revisa: … |

The office pipeline adds the answers of rows that are or were [on the site](office-publication.md#what-happens-to-each-row).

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

## From row to page

`scripts/sheet-status/publish-build.ts` prepares the rows that go out for the [office pipeline](office-publication.md).
It produces every photo into a staging folder and only then replaces `.generated/sheet-media` and
`.generated/sheet-listings.json`, so a failed read leaves the previous ones untouched. Any site build while that file
exists needs `AP_SHEET_MEDIA_DIR` to point at the photos.

| Page field | Source |
|---|---|
| id and URL | the route already live for that listing; otherwise `ap-` + the first 6 hex characters of sha256(the UUID at the end of `Link Actempus`) and `<barrio>-<district>-madrid-<id>` |
| place | the barrio table; never the raw cell |
| price, area, rooms, energy, availability | `VALOR`, `MT2`, `HABITACIONES`, `BAÑOS`, energy columns, `Disponibilidad` |
| constants | sale, apartment, Madrid, supplier Arctempus, area type unspecified, location precision neighborhood |
| features | yes-like values (`Sí`, `si`, `x`, checkbox) in Ascensor, Terraza, Garage, Trastero, Porteria, Aire acondicionado, Calefaccion; `Planta` reduced to the floor (`3º D` → `3ª`, door dropped); `Orientacion` only when every word is exterior/interior or a compass point. Anything else is left out. |
| texts and photo `alt` | templated from those facts; no claims beyond them |
| photo scene | `circulation` for every photo, so the gallery shows one neutral "Recorrido" label instead of unchecked room names |
| contact | the Alfaro & Partners team, or a known contact when `Contacto` names one (list in `scripts/sheet-status/listing.ts`) |

When the file exists, [the Sheet catalogue](sheet-catalogue.md) selects the complete public set. Validators
check that selection and its photos, and reject collisions and invalid drafts. Without it the original authored fixtures apply.

## Size guard

```bash
bun run size-guard          # checks dist/
bun run size-guard -- out/  # any build folder
```

Sums every file in the folder (symlinks are not followed), prints the total and the five largest top-level
entries, and exits 1 above 45 MiB (47,185,920 bytes; IONOS gives 50 MB). The office workflow runs it in
`deploy-ionos.yml` right after `bun run build:ionos` and before the site upload, so an oversized build fails
the whole run and nothing reaches IONOS.

