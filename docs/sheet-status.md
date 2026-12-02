# Sheet status (office self-service, phase 2)

The office keeps the inventory in a Google Sheet (tab `Hoja 1`, row 1 = headers, one property per row).
`scripts/sheet-status/run.ts` reads that Sheet and Google Drive with a service account, decides for every
property row what is still missing before it could be published, and, only when asked, writes a short
Spanish status into `Estado / Respuesta web`.

**It publishes nothing.** The site build, photos and IONOS upload are later phases.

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
