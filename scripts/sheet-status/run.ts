import { ConfigError, Google, HttpError, NetworkError, getAccessToken, loadConfig } from './google';
import { HeaderError, buildHeaderMap, columnLetter, evaluateRow, readRow, statusText, type DriveFacts } from './rules';

const SHEET = "'Hoja 1'";

interface Planned {
  row: number;
  status: string;
}

const trimTrailing = (values: unknown[]) => {
  const out = values.map((v) => (v === undefined || v === null ? '' : v));
  while (out.length && out[out.length - 1] === '') out.pop();
  return out;
};
const same = (a: unknown[], b: unknown[]) => JSON.stringify(trimTrailing(a)) === JSON.stringify(trimTrailing(b));
const cellString = (value: unknown) => (value === undefined || value === null ? '' : String(value));

async function main(args: string[]): Promise<number> {
  const unknownArgs = args.filter((a) => a !== '--write');
  if (unknownArgs.length) throw new ConfigError('Usage: bun scripts/sheet-status/run.ts [--write]');
  const write = args.includes('--write');
  const config = loadConfig(process.env);

  const google = new Google(await getAccessToken(config.account), config.sheetId);
  const [rows = []] = await google.batchGet([SHEET]);
  const header = rows[0] ?? [];
  const map = buildHeaderMap(header);

  const planned: Planned[] = [];
  let publishable = 0;
  let checked = 0;
  for (let i = 1; i < rows.length; i++) {
    const fields = readRow(rows[i] ?? [], map);
    if (!fields.link) continue;
    const certificate = fields.certificateId ? await google.fileAccess(fields.certificateId, 'file') : 'missing';
    const photosFolder = fields.photosFolderId ? await google.fileAccess(fields.photosFolderId, 'folder') : 'missing';
    const imageCount = photosFolder === 'ok' && fields.photosFolderId ? await google.countImages(fields.photosFolderId) : 0;
    const drive: DriveFacts = { certificate, photosFolder, imageCount };
    const { missing } = evaluateRow(fields, drive);
    const row = i + 1;
    if (missing.length === 0) publishable++;
    if (fields.checked) checked++;
    const state = missing.length ? `missing ${missing.map((m) => m.code).join(',')}` : 'ready';
    console.log(`row ${row}: ${state}`);
    planned.push({ row, status: statusText(fields.checked, missing.map((m) => m.label)) });
  }

  const summary = `rows=${planned.length} publishable=${publishable} checked=${checked}`;
  if (!write) {
    const pending = planned.filter((p) => cellString(rows[p.row - 1]?.[map.status]) !== p.status).length;
    console.log(`dry run: ${summary} cells_to_change=${pending} cells_written=0`);
    return 0;
  }

  const linkColumn = columnLetter(map.link);
  const statusColumn = columnLetter(map.status);
  const [freshHeader = [], freshLinks = [], freshStatus = []] = await google.batchGet([
    `${SHEET}!1:1`,
    `${SHEET}!${linkColumn}:${linkColumn}`,
    `${SHEET}!${statusColumn}:${statusColumn}`,
  ]);
  const originalLinks = rows.map((r) => r?.[map.link]);
  if (!same(header, freshHeader[0] ?? []) || !same(originalLinks, freshLinks.map((r) => r?.[0]))) {
    console.error('Sheet changed during the run (headers or Link Actempus column differ). Nothing was written.');
    return 1;
  }

  const data = planned
    .filter((p) => cellString(freshStatus[p.row - 1]?.[0]) !== p.status)
    .map((p) => ({ range: `${SHEET}!${statusColumn}${p.row}`, values: [[p.status]] }));
  if (data.length === 0) {
    console.log(`write: ${summary} cells_written=0 (all statuses already current)`);
    return 0;
  }

  try {
    const written = await google.batchUpdate(data);
    console.log(`write: ${summary} cells_written=${written}`);
    return 0;
  } catch (error) {
    if (error instanceof HttpError && error.status >= 400 && error.status < 500) {
      console.error(`${error.message}. Google rejected the write; nothing was written.`);
    } else {
      const detail = error instanceof HttpError || error instanceof NetworkError ? error.message : 'unexpected error';
      console.error(`${detail}. Write outcome UNCERTAIN: check the "Estado / Respuesta web" column before running again.`);
    }
    return 1;
  }
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    const known = error instanceof ConfigError || error instanceof HeaderError
      || error instanceof HttpError || error instanceof NetworkError;
    const name = error instanceof Error ? error.name : 'unknown';
    console.error(known ? (error as Error).message : `Unexpected ${name}; details withheld because logs are public.`);
    console.error('Nothing was written.');
    process.exitCode = 1;
  },
);
