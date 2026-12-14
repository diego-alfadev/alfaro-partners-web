# Sheet status (office self-service, phases 2–3)

The office keeps the inventory in a Google Sheet (tab `Hoja 1`, row 1 = headers, one property per row).
`scripts/sheet-status/run.ts` reads that Sheet and Google Drive with a service account, decides for every
property row what is still missing before it could be published, and, only when asked, writes a short
Spanish status into `Estado / Respuesta web`.

**It publishes nothing.** Photos are prepared by a separate step (below); the site build and IONOS upload are later phases.

## Columns

Headers are matched after trimming spaces. The run stops (non-zero exit, nothing written) if a required
header is missing or appears twice.

| Purpose | Headers |
|---|---|
| Inventory | `DIRECCIÓN`, `BARRIO`, `VALOR`, `MT2`, `HABITACIONES`, `BAÑOS`, `Link Actempus` |
| Office controls | `Publicar en web` (checkbox), `Calificación energética`, `Consumo (kWh/m² año)`, `Emisiones (kg CO₂/m² año)`, `Certificado energético (enlace)`, `Carpeta fotos web (enlace)` |
| Output (the only column written) | `Estado / Respuesta web` |

A property row is a row with a non-empty `Link Actempus`. `Disponibilidad` is not required: publication and
availability are decoupled.

## Rules

| Code | Requirement | Label in the status |
|---|---|---|
| `address` | `DIRECCIÓN` not empty | dirección |
| `neighborhood` | `BARRIO` not empty | barrio |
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
