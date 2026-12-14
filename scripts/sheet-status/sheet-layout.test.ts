import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { SheetLayout } from './google';
import { rowStatus } from './office-return';
import { COLOURS, CONTROL, RETIRED, WEB_BLOCK, planLayout } from './sheet-layout';
import { buildHeaderMap } from './rules';

/** Column names of the office Sheet, in their order before the change. */
const before = ['DIRECCIÓN ', 'BARRIO ', 'VALOR', 'IBI', 'COMUNIDAD', 'MT2', 'HABITACIONES', 'BAÑOS', 'Planta', 'Aire acondicionado',
  'Calefaccion ', 'Ascensor', 'Situacion', 'Orientacion', 'Porteria', 'Terraza', 'Cuarto de lavado', 'Garage', 'Trastero', 'Equipamiento',
  'Extras', 'Publicada Redes', 'Portada', 'DOSSIER LISTO', 'Publicacion WEB', 'Notas / Pendiente de Publicación', 'URL', 'PRE', 'URL FINAL',
  ' Link Actempus', 'Estado / Respuesta web', 'Datos leídos el', 'PRE actualizado el', 'Publicar en web', 'Aprobar esta PRE', 'Versión PRE',
  'Disponibilidad', 'Calificación energética', 'Consumo (kWh/m² año)', 'Emisiones (kg CO₂/m² año)', 'Certificado energético (enlace)',
  'Carpeta fotos web (enlace)'];
const span = (startColumnIndex: number) => ({ ranges: [{ startColumnIndex, endColumnIndex: startColumnIndex + 1 }] });
const sheets = (): SheetLayout[] => [
  { properties: { sheetId: 0, title: 'Hoja 1', gridProperties: { rowCount: 996, columnCount: 42 } }, conditionalFormats: [span(30), span(2), span(27)] },
  { properties: { sheetId: 77, title: 'Control web' } },
];
type Request = Record<string, any>;
const of = (requests: Request[], kind: string) => requests.filter((request) => kind in request).map((request) => request[kind]);

/** What Google does with a move: the destination counts columns before anything is taken out. */
function moved(header: string[], requests: Request[]) {
  const out = [...header];
  for (const { source, destinationIndex } of of(requests, 'moveDimension')) {
    const [item] = out.splice(source.startIndex, 1);
    out.splice(destinationIndex - (source.startIndex < destinationIndex ? 1 : 0), 0, item!);
  }
  return out;
}

test('the web columns end up together after the basic data; every other column keeps its place and nothing is deleted', () => {
  const { requests } = planLayout(sheets(), before) as { requests: Request[] };
  const after = moved(before, requests);
  const web = WEB_BLOCK.map(({ header }) => header);
  assert.deepEqual(after.slice(0, 8), before.slice(0, 8));
  assert.deepEqual(after.slice(8, 18).map((name) => name.trim()), web);
  const rest = (list: string[]) => list.filter((name) => !web.includes(name.trim() as never));
  assert.deepEqual(rest(after), rest(before));
  buildHeaderMap(after);
  assert.ok(!requests.some((request) => /^delete(?!ConditionalFormatRule)/.test(Object.keys(request)[0]!)));

  const hidden = of(requests, 'updateDimensionProperties').filter(({ properties }) => properties.hiddenByUser);
  assert.deepEqual(hidden.map(({ range }) => after[range.startIndex]), RETIRED);
  const status = after.indexOf('Estado / Respuesta web');
  for (const { rule } of of(requests, 'addConditionalFormatRule')) assert.equal(rule.ranges[0].startColumnIndex, status);
});

test('no cell of the inventory is written, only its format and header notes', () => {
  const { requests } = planLayout(sheets(), before) as { requests: Request[] };
  assert.ok(of(requests, 'updateCells').every(({ start }) => start.sheetId === 78));
  for (const { range, fields } of of(requests, 'repeatCell')) assert.ok(range.sheetId === 78 || !/userEnteredValue|\*/.test(fields));
  for (const { rule, range } of of(requests, 'setDataValidation')) assert.ok(range.sheetId === 78 || rule.strict === false);
});

test('only colour rules of managed columns are replaced, last first', () => {
  const { requests } = planLayout(sheets(), before) as { requests: Request[] };
  assert.deepEqual(of(requests, 'deleteConditionalFormatRule').map(({ index }) => index), [2, 0]);
});

test('running it again neither moves, protects nor creates anything twice', () => {
  const first = planLayout(sheets(), before) as { requests: Request[] };
  const main = sheets()[0]!;
  const next = planLayout([
    { ...main, conditionalFormats: of(first.requests, 'addConditionalFormatRule').map(({ rule }) => rule),
      protectedRanges: of(first.requests, 'addProtectedRange').map(({ protectedRange }) => protectedRange) },
    { properties: { sheetId: 77, title: 'Control web', hidden: true } }, { properties: { sheetId: 78, title: CONTROL } },
  ], moved(before, first.requests)) as { requests: Request[] };
  for (const kind of ['moveDimension', 'addProtectedRange', 'addSheet', 'updateCells']) assert.deepEqual(of(next.requests, kind), [], kind);
  assert.equal(of(next.requests, 'deleteConditionalFormatRule').length, COLOURS.length);
});

test('a renamed column stops the change before planning anything', () => {
  assert.throws(() => planLayout(sheets(), before.map((name) => (name === 'VALOR' ? 'Precio' : name))), /VALOR/);
});

test('every answer a row can get has a colour, except the one that asks for nothing', () => {
  const fields = { checked: false, unchecked: false, finalUrl: '', availability: 'sold' };
  const said = (['publish', 'withdraw', 'conflict', 'idle', 'held'] as const).flatMap((outcome) => [true, false].flatMap((checked) =>
    [[], [{ code: 'price', label: 'precio' }], [{ code: 'capacity', label: 'x' }]].map((missing) => {
      const plan = { row: 2, fields: { ...fields, checked }, identity: null, authored: false, missing } as never;
      return rowStatus(plan, { outcomes: new Map([[plan, outcome]]), held: [], orphans: [], withdrawals: [], keepsLast: false }, false);
    })));
  for (const status of said) assert.ok(COLOURS.some(({ word }) => status.startsWith(word)) || status.startsWith('Sin publicar.'), status);
});
