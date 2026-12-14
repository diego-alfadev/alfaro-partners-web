import type { Google } from './google';
import { pageUrl, type Decision, type RowPlan } from './plan';
import { SHEET, type Build } from './publish-build';
import { HEADERS, OPTIONAL_HEADERS, buildHeaderMap, columnLetter, describeMissing, statusText, type HeaderMap } from './rules';

type Source = Pick<Google, 'batchGet' | 'batchUpdate'>;
type Cells = { range: string; values: string[][] }[];

export class SheetChanged extends Error {}

const CHANGED = 'Pendiente: la fila cambió mientras se actualizaba la web. Vuelve a pedir la actualización.';
const PUBLISHED = { available: 'Publicada.', reserved: 'Publicada como reservada.', sold: 'Publicada como vendida.' };

/** The office reads this in the row, so it says what visitors see now and what to do next. */
export function rowStatus(plan: RowPlan, { outcomes, keepsLast }: Decision, firstRun: boolean): string {
  const { fields, missing } = plan;
  const outcome = outcomes.get(plan);
  if (outcome === 'publish') return PUBLISHED[fields.availability!];
  if (outcome === 'withdraw') return 'Retirada de la web.';
  if (missing.some(({ code }) => code === 'capacity')) {
    return 'No cabe: la web está llena. Retira otra vivienda o consulta al responsable técnico.';
  }
  if (outcome !== 'held') {
    if (!fields.checked && !missing.length && fields.finalUrl) return 'Retirada de la web. Marca «Publicar en web» para que vuelva a salir.';
    return statusText(fields.checked, missing);
  }
  if (fields.checked) return `Conflicto: en la web sigue la versión anterior. ${describeMissing(missing)}`;
  if (fields.unchecked && keepsLast) {
    return 'Conflicto: es la única vivienda publicada y la web no puede quedarse sin ninguna. Publica otra antes, o ponla como Vendido.';
  }
  if (fields.unchecked && !firstRun) return `Conflicto: no se ha retirado. ${describeMissing(missing)}`;
  return ['Conflicto: sigue publicada, pero «Publicar en web» no está marcada. Márcala para mantenerla y aplicar los cambios.',
    fields.unchecked ? 'Si la dejas sin marcar, se retirará en la próxima actualización.' : 'Para retirarla, márcala y vuelve a desmarcarla.',
    describeMissing(missing)].filter(Boolean).join(' ');
}

const INPUTS = [...Object.keys(HEADERS), ...Object.keys(OPTIONAL_HEADERS)].filter((key) => key !== 'status') as (keyof HeaderMap)[];
const inputsOf = (cells: unknown[], map: HeaderMap) => JSON.stringify(INPUTS.map((key) => cells[map[key]!] ?? ''));

/** Finds each row again in a fresh read: rows can be sorted, inserted or edited while the site is being built. */
async function locate(source: Source, { rows, plans }: Build) {
  const [fresh = []] = await source.batchGet([SHEET]);
  const before = buildHeaderMap(rows[0] ?? []);
  const map = buildHeaderMap(fresh[0] ?? []);
  const keys = fresh.map((cells) => inputsOf(cells, map));
  const links = fresh.map((cells) => cells[map.link]);
  const only = (list: unknown[], value: unknown) => {
    const index = list.indexOf(value);
    return index > 0 && list.lastIndexOf(value) === index ? index : -1;
  };
  const found = new Map<RowPlan, { index: number; same: boolean }>();
  for (const plan of plans) {
    const key = inputsOf(rows[plan.row - 1]!, before);
    const index = keys[plan.row - 1] === key ? plan.row - 1 : only(keys, key);
    if (index > 0) found.set(plan, { index, same: true });
    else {
      const moved = plan.fields.link ? only(links, rows[plan.row - 1]![before.link]) : -1;
      if (moved > 0) found.set(plan, { index: moved, same: false });
    }
  }
  return { fresh, map, found };
}

/** Last look before touching the site: a box ticked or unticked meanwhile must not be acted on with the old value. */
export async function assertCurrent(source: Source, build: Build): Promise<void> {
  const { fresh, map, found } = await locate(source, build);
  for (const [plan, outcome] of build.decision.outcomes) {
    if (outcome !== 'publish' && outcome !== 'withdraw') continue;
    const place = found.get(plan);
    if (!place || fresh[place.index]![map.publish] !== plan.fields.checked) throw new SheetChanged();
  }
}

export async function writeRows(source: Source, build: Build): Promise<number> {
  const { fresh, map, found } = await locate(source, build);
  const data: Cells = [];
  for (const [plan, { index, same }] of found) {
    const set = (column: number, value: string) => {
      if ((fresh[index]![column] ?? '') !== value) data.push({ range: `${SHEET}!${columnLetter(column)}${index + 1}`, values: [[value]] });
    };
    set(map.status, same ? rowStatus(plan, build.decision, build.firstRun) : CHANGED);
    if (same && !plan.fields.finalUrl && build.decision.outcomes.get(plan) === 'publish') set(map.finalUrl, pageUrl(plan.identity!.routeKey));
  }
  if (!data.length) return 0;
  // Even a timeout can follow a successful write, so nothing is retried here; the next run writes what is missing.
  if (await source.batchUpdate(data) !== data.length) throw new Error('Sheet write incomplete.');
  return data.length;
}

const MIB = 1024 * 1024;
/** A listing with 15 photos, measured on real ones; only used until there are enough to average. */
const TYPICAL_LISTING = 2.5 * MIB;

export function capacityBar(used: number, limit: number): string {
  const ratio = Math.min(1, used / limit);
  const blocks = Math.round(ratio * 20);
  return `${'█'.repeat(blocks)}${'░'.repeat(20 - blocks)} ${Math.round(ratio * 100)} % (${Math.round(used / MIB)} de ${Math.round(limit / MIB)} MB)`;
}

export function roomFor(used: number, limit: number, photoBytes: number[]): number {
  const average = photoBytes.length ? photoBytes.reduce((sum, bytes) => sum + bytes, 0) / photoBytes.length : 0;
  return Math.max(0, Math.floor((limit - used) / Math.max(average, TYPICAL_LISTING)));
}

const moment = (now: Date) => new Intl.DateTimeFormat('es-ES', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Madrid' }).format(now);
const listRows = (rows: number[]) => (rows.length ? `${rows.length} · ${rows.length === 1 ? 'fila' : 'filas'} ${rows.join(', ')}` : 'Ninguna');

/** Rows 4 to 11 of the control tab. Rows 1 and 2 belong to the button (scripts/office-trigger/Office.gs). */
const SUMMARY = "'Actualización web'!A4:B11";
export const summaryOk = ({ plans, decision, live, catalogue, photoBytes }: Build, used: number, limit: number, now: Date): string[][] => {
  const rows = (...wanted: string[]) => plans.filter((plan) => wanted.includes(decision.outcomes.get(plan)!)).map(({ row }) => row).sort((a, b) => a - b);
  const room = roomFor(used, limit, photoBytes);
  const ids = [...catalogue.authored, ...catalogue.listings.map(({ publicId }) => publicId)];
  return [
    ['Último resultado', `Web actualizada. ${moment(now)}`],
    ['Espacio ocupado', capacityBar(used, limit)],
    ['Viviendas que aún caben', room ? `Unas ${room}` : 'Ninguna: retira alguna antes de publicar otra'],
    ['Viviendas en la web', String(ids.length)],
    ['Con conflicto', listRows(rows('held', 'conflict'))],
    ['Nuevas', String(ids.filter((id) => !live.has(id)).length)],
    ['Retiradas', listRows(rows('withdraw'))],
    ['Publicadas sin fila en la hoja', decision.orphans.map((id) => pageUrl(live.get(id)!)).join('\n') || 'Ninguna'],
  ];
};

/** The tab is optional: without it the rows still get their answer and the run still counts. */
export async function writeSummary(source: Source, values: string[][]): Promise<boolean> {
  try {
    await source.batchUpdate([{ range: SUMMARY.replace('B11', `B${3 + values.length}`), values }]);
    return true;
  } catch {
    return false;
  }
}

export const summaryFailed = (reason: string, now: Date) => [['Último resultado', `${reason} ${moment(now)}`]];
