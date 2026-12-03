import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ibizaListing } from '../../src/data/listings/ibiza-ap-k7r2';
import { ibizaRetiroListing } from '../../src/data/listings/ibiza-retiro-ap-l8v3';
import { diffCatalogue, formatDiff, planRows, selectRows, type AuthoredInfo, type DriveLookup } from './plan';
import { buildHeaderMap } from './rules';

const headers = [
  'DIRECCIÓN', 'BARRIO', 'VALOR', 'MT2', 'HABITACIONES', 'BAÑOS', ' Link Actempus', 'Publicar en web', 'Disponibilidad',
  'Calificación energética', 'Consumo (kWh/m² año)', 'Emisiones (kg CO₂/m² año)', 'Certificado energético (enlace)',
  'Carpeta fotos web (enlace)', 'Estado / Respuesta web', 'URL FINAL',
];
const map = buildHeaderMap(headers);
const FILE = 'aBcDeFgHiJkLmNoPqRsTuVwXyZ012';
const FOLDER = 'zYxWvUtSrQpOnMlKjIhGfEdCbA987';
const L8V3_URL = 'https://www.alfaropartners.es/inmuebles/ibiza-retiro-madrid-ap-l8v3/';

function cells(patch: Record<string, unknown> = {}): unknown[] {
  const values: Record<string, unknown> = {
    'DIRECCIÓN': 'Calle Ficticia 1', BARRIO: 'Ibiza', VALOR: 500000, MT2: 80, HABITACIONES: 2, 'BAÑOS': 1,
    ' Link Actempus': 'https://app.example.test/x/0f8fad5b-d9cb-469f-a165-70867728950e', 'Publicar en web': true,
    Disponibilidad: 'Disponible', 'Calificación energética': 'D', 'Consumo (kWh/m² año)': 100,
    'Emisiones (kg CO₂/m² año)': 20, 'Certificado energético (enlace)': FILE, 'Carpeta fotos web (enlace)': FOLDER,
    'URL FINAL': '', ...patch,
  };
  return headers.map((h) => values[h]);
}

const l8v3Today = cells({
  'URL FINAL': L8V3_URL, 'Publicar en web': false, Disponibilidad: '', 'Calificación energética': '',
  'Consumo (kWh/m² año)': '', 'Emisiones (kg CO₂/m² año)': '', 'Certificado energético (enlace)': '', 'Carpeta fotos web (enlace)': '',
  ' Link Actempus': 'https://app.example.test/x/11111111-2222-4333-8444-555555555555',
});

function fakeDrive() {
  const calls: string[] = [];
  const drive: DriveLookup = {
    fileAccess: async (_id, expect) => {
      calls.push(expect);
      return 'ok';
    },
    countImages: async () => {
      calls.push('count');
      return 6;
    },
  };
  return { drive, calls };
}

const authored = new Map<string, AuthoredInfo>([
  ['ap-l8v3', { listing: ibizaRetiroListing, ready: true }],
  ['ap-k7r2', { listing: ibizaListing, ready: false }],
]);

test('today: ap-l8v3 row is unchecked and lacks availability and certificate, so it would be withdrawn', async () => {
  const { drive } = fakeDrive();
  const plans = await planRows([headers, l8v3Today], map, drive, authored);
  assert.equal(plans.length, 1);
  assert.equal(plans[0]!.row, 2);
  assert.equal(plans[0]!.identity?.publicId, 'ap-l8v3');
  assert.equal(plans[0]!.authored, 'ready');
  assert.deepEqual(plans[0]!.missing.map((m) => m.code), ['availability', 'certificate']);
  const selected = selectRows(plans);
  const diff = diffCatalogue(['ap-l8v3'], [...selected.sheet, ...selected.authored], plans);
  assert.deepEqual(diff.withdraw, [{ publicId: 'ap-l8v3', reason: 'row 2: "Publicar en web" not checked; missing availability,certificate' }]);
  const text = formatDiff(diff).join('\n');
  assert.match(text, /WITHDRAW ap-l8v3/);
  assert.doesNotMatch(text, /withdraw: none/);
});

test('once the office checks the box and fills availability and certificate, ap-l8v3 is kept and nothing is withdrawn', async () => {
  const { drive, calls } = fakeDrive();
  const fixed = cells({
    'URL FINAL': L8V3_URL, 'Calificación energética': '', 'Consumo (kWh/m² año)': '', 'Emisiones (kg CO₂/m² año)': '',
    'Carpeta fotos web (enlace)': '',
  });
  const plans = await planRows([headers, fixed, cells()], map, drive, authored);
  assert.deepEqual(plans.map((p) => p.missing), [[], []]);
  assert.deepEqual(calls, ['file', 'file', 'folder', 'count']);
  const selected = selectRows(plans);
  assert.deepEqual(selected.authored.map((p) => p.identity!.publicId), ['ap-l8v3']);
  assert.deepEqual(selected.sheet.map((p) => p.identity!.publicId), ['ap-c812e1']);
  const diff = diffCatalogue(['ap-l8v3'], [...selected.sheet, ...selected.authored], plans);
  assert.deepEqual(diff.publish.map((p) => p.identity!.publicId), ['ap-c812e1']);
  assert.deepEqual(diff.keep.map((p) => p.identity!.publicId), ['ap-l8v3']);
  assert.deepEqual(diff.withdraw, []);
  const text = formatDiff(diff).join('\n');
  assert.match(text, /withdraw: none/);
  assert.match(text, /publish \(new\): ap-c812e1 \(row 3, Sheet\)/);
  assert.match(text, /keep: ap-l8v3 \(row 2, authored\)/);
});

test('a live id with no Sheet row is withdrawn with that reason', () => {
  const diff = diffCatalogue(['ap-l8v3'], [], []);
  assert.deepEqual(diff.withdraw, [{ publicId: 'ap-l8v3', reason: 'no Sheet row has this id in URL FINAL' }]);
});

test('an authored listing that is not production-ready gets its own bucket, never "publish"', async () => {
  const { drive } = fakeDrive();
  const row = cells({ 'URL FINAL': 'https://x.test/inmuebles/ibiza-madrid-ap-k7r2/' });
  const plans = await planRows([headers, row], map, drive, authored);
  const selected = selectRows(plans);
  assert.equal(selected.authored.length, 0);
  assert.equal(selected.sheet.length, 0);
  assert.deepEqual(selected.authoredNotReady.map((p) => p.identity!.publicId), ['ap-k7r2']);
  const diff = diffCatalogue([], [], plans);
  assert.deepEqual(diff.authoredNotReady.map((p) => p.identity!.publicId), ['ap-k7r2']);
  assert.match(formatDiff(diff).join('\n'), /authored, not ready: ap-k7r2 \(row 2\)/);
});

test('two rows with the same identity, or a route taken by an authored listing, block', async () => {
  const { drive } = fakeDrive();
  const same = cells({ 'URL FINAL': 'https://x.test/inmuebles/ibiza-retiro-madrid-ap-1a2b3c/' });
  const taken = cells({
    'URL FINAL': 'https://x.test/inmuebles/ibiza-retiro-madrid-ap-l8v3-ap-9z9z/',
    ' Link Actempus': 'https://app.example.test/x/21111111-2222-4333-8444-555555555555',
  });
  const plans = await planRows([headers, same, same, cells()], map, drive, authored);
  assert.deepEqual(plans.map((p) => p.missing.map((m) => m.code)), [['duplicate_id'], ['duplicate_id'], []]);
  assert.equal(plans[0]!.missing[0]!.label, 'identificador único (otra fila usa el mismo)');
  const collide = await planRows([headers, taken], map, drive, new Map([
    ['ap-l8v3', { listing: { ...ibizaRetiroListing, routeKey: 'ibiza-retiro-madrid-ap-l8v3-ap-9z9z' }, ready: true }],
  ]));
  assert.deepEqual(collide[0]!.missing.map((m) => m.code), ['route_collision']);
});

test('rows without Link Actempus are not properties', async () => {
  const { drive, calls } = fakeDrive();
  const plans = await planRows([headers, cells({ ' Link Actempus': '' }), []], map, drive, authored);
  assert.deepEqual(plans, []);
  assert.deepEqual(calls, []);
});
