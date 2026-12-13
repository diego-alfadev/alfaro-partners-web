import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyReturn, assertUnchanged, prepareReturn } from './office-return';
import { diffCatalogue, planRows, selectRows } from './plan';
import { HEADERS, buildHeaderMap, type HeaderKey } from './rules';

// Put output cells at AA and AB, away from their positions in the real Sheet.
const keys: HeaderKey[] = (Object.keys(HEADERS) as HeaderKey[]).filter((key) => key !== 'status' && key !== 'finalUrl');
keys.push('status', 'finalUrl');
const headers = [...Array(12).fill(''), ...keys.map((key) => HEADERS[key])];
const map = buildHeaderMap(headers);
const fixed = 'https://alfaropartners.es/inmuebles/salamanca-madrid-ap-test/';
const generated = 'https://alfaropartners.es/inmuebles/ibiza-retiro-madrid-ap-c812e1/';
const drive = {
  fileAccess: async () => 'ok' as const,
  countImages: async () => 6,
};

function row(patch: Partial<Record<HeaderKey, unknown>> = {}) {
  const values: Record<HeaderKey, unknown> = {
    address: 'Ficticia 1', neighborhood: 'Ibiza', price: 250000, area: 85, rooms: 2, bathrooms: 1,
    link: 'https://example.test/0f8fad5b-d9cb-469f-a165-70867728950e', publish: true, availability: 'Disponible',
    energyRating: 'C', energyConsumption: 100, energyEmissions: 15, certificate: 'a'.repeat(22),
    photosFolder: 'b'.repeat(22), status: '', finalUrl: '', ...patch,
  };
  return [...Array(12).fill(''), ...keys.map((key) => values[key])];
}

function fake(rows: unknown[][]) {
  const batches: { range: string; values: string[][] }[][] = [];
  return {
    batches,
    async batchGet(ranges: string[]) {
      assert.deepEqual(ranges, ["'Hoja 1'"]);
      return [rows];
    },
    async batchUpdate(data: typeof batches[number]) {
      batches.push(data);
      return data.length;
    },
  };
}

async function prepare(rows: unknown[][], live: string[] = []) {
  const plans = await planRows(rows, map, drive, new Map());
  return prepareReturn(rows, plans, diffCatalogue(live, selectRows(plans).sheet, plans));
}

const cell = (position: string, value: string) => ({ range: "'Hoja 1'!" + position, values: [[value]] });

test('only deployed publish/keep rows get a stable URL; existing cells and unlinked rows are untouched', async () => {
  for (const live of [['ap-test'], ['ap-c812e1']]) {
    const rows = [headers, row(), [], row({ finalUrl: fixed }), row({ link: '' })];
    const google = fake(rows);
    assert.equal(await applyReturn(google, await prepare(rows, live), 'published'), 3);
    assert.deepEqual(google.batches, [[
      cell('AA2', 'Publicada en la web.'), cell('AB2', generated), cell('AA4', 'Publicada en la web.'),
    ]]);
  }
});

test('rerunning after a neighborhood edit preserves the fixed URL and skips an empty batch', async () => {
  const rows = [headers, row({ neighborhood: 'Salamanca', finalUrl: generated, status: 'Publicada en la web.' })];
  const google = fake(rows);
  assert.equal(await applyReturn(google, await prepare(rows, ['ap-c812e1']), 'published'), 0);
  assert.deepEqual(google.batches, []);
});

test('post-conversion, authored, unchecked and invalid rows get actionable feedback, never a new URL', async () => {
  const rows = [headers, row(), row({ finalUrl: fixed }), row({ publish: false, finalUrl: generated.replace('c812e1', '123456') }),
    row({ link: 'invalid' })];
  const plans = await planRows(rows, map, drive, new Map());
  plans[0]!.missing.push({ code: 'photos_produced', label: 'fotos utilizables (4 de 5)' });
  plans[1]!.authored = 'not_ready';
  const google = fake(rows);
  const prepared = prepareReturn(rows, plans, diffCatalogue([], [], plans));
  assert.equal(await applyReturn(google, prepared, 'published'), 4);
  assert.deepEqual(google.batches, [[
    cell('AA2', 'No puede salir en la web: falta fotos utilizables (4 de 5).'),
    cell('AA3', 'La ficha web requiere revisión antes de publicarse.'),
    cell('AA4', 'Lista. Marca «Publicar en web» para que salga.'),
    cell('AA5', 'No puede salir en la web: falta Link Actempus válido.'),
  ]]);
});

test('an otherwise complete row omitted from the final catalogue cannot claim success', async () => {
  const rows = [headers, row()];
  const plans = await planRows(rows, map, drive, new Map());
  const google = fake(rows);
  const prepared = prepareReturn(rows, plans, diffCatalogue([], [], plans));
  assert.equal(await applyReturn(google, prepared, 'published'), 1);
  assert.deepEqual(google.batches, [[cell('AA2', 'La ficha web requiere revisión antes de publicarse.')]]);
});

for (const outcome of ['capacity', 'blocked'] as const) {
  test(outcome + ': explain the stop without a success or URL, including what the office can fix', async () => {
    const rows = [headers, row(), row({ finalUrl: fixed, certificate: '' })];
    const google = fake(rows);
    assert.equal(await applyReturn(google, await prepare(rows, ['ap-test']), outcome), 2);
    const reason = outcome === 'capacity'
      ? 'No se actualizó la web: se superó el límite de espacio (45 MiB).'
      : 'No se actualizó la web: revisa las fichas que se retirarían.';
    assert.deepEqual(google.batches, [[cell('AA2', reason), cell('AA3', reason + ' Falta: certificado.')]]);
  });
}

test('recheck the complete snapshot before upload AND before the write, including both output cells', async () => {
  for (const key of ['header', 'publish', 'link', 'status', 'finalUrl', 'price', 'new row'] as const) {
    const rows = [headers.slice(), row()];
    const google = fake(rows);
    const prepared = await prepare(rows);
    await assertUnchanged(google, prepared);
    if (key === 'header') rows[0]![map.publish] = 'changed';
    else if (key === 'new row') rows.push(row());
    else rows[1]![map[key]] = key === 'publish' ? false : 'changed';
    await assert.rejects(assertUnchanged(google, prepared), /Sheet changed/);
    await assert.rejects(applyReturn(google, prepared, 'published'), /Sheet changed/);
    assert.deepEqual(google.batches, []);
  }
});

test('a failed reread makes no write; failed and short writes are never retried', async () => {
  const rows = [headers, row()];
  const prepared = await prepare(rows);
  const google = fake(rows);
  const broken = async (): Promise<never> => { throw new Error('test failure'); };
  await assert.rejects(applyReturn({ ...google, batchGet: broken }, prepared, 'blocked'));
  assert.deepEqual(google.batches, []);
  for (const fail of [true, false]) {
    let calls = 0;
    const batchUpdate = async () => {
      calls++;
      return fail ? broken() : 1;
    };
    await assert.rejects(applyReturn({ ...google, batchUpdate }, prepared, 'published'), /uncertain/i);
    assert.equal(calls, 1);
  }
});

test('blocked withdrawal feedback identifies the unchecked row and authored review', async () => {
  const rows = [headers, row({ publish: false }), row({ finalUrl: fixed })];
  const plans = await planRows(rows, map, drive, new Map());
  plans[1]!.authored = 'not_ready';
  const google = fake(rows);
  const prepared = prepareReturn(rows, plans, diffCatalogue(['ap-c812e1', 'ap-test'], [], plans));
  assert.equal(await applyReturn(google, prepared, 'blocked'), 2);
  const reason = 'No se actualizó la web: revisa las fichas que se retirarían.';
  assert.deepEqual(google.batches, [[
    cell('AA2', reason + ' «Publicar en web» está desmarcada.'),
    cell('AA3', reason + ' La ficha web requiere revisión antes de publicarse.'),
  ]]);
});

test('a stopped run points at the published row to fix; rows never published keep their usual checklist', async () => {
  const other = (id: string) => 'https://example.test/0f8fad5b-d9cb-469f-a165-' + id;
  const rows = [headers, row(), row({ publish: false, finalUrl: fixed, link: other('000000000001') }),
    row({ publish: false, link: other('000000000002') }), row({ publish: false, certificate: '', link: other('000000000003') })];
  const google = fake(rows);
  await applyReturn(google, await prepare(rows), 'blocked');
  const reason = 'No se actualizó la web: revisa las fichas que se retirarían.';
  assert.deepEqual(google.batches, [[
    cell('AA2', reason),
    cell('AA3', reason + ' «Publicar en web» está desmarcada.'),
    cell('AA4', 'Lista. Marca «Publicar en web» para que salga.'),
    cell('AA5', 'Para publicar falta: certificado.'),
  ]]);
});

test('a stop without any published or checked row to point at is announced on every row', async () => {
  const rows = [headers, row({ publish: false }), row({ publish: false, certificate: '', link: 'https://example.test/0f8fad5b-d9cb-469f-a165-000000000001' })];
  const google = fake(rows);
  await applyReturn(google, await prepare(rows, ['ap-test']), 'blocked');
  const reason = 'No se actualizó la web: revisa las fichas que se retirarían.';
  assert.deepEqual(google.batches, [[
    cell('AA2', reason + ' «Publicar en web» está desmarcada.'),
    cell('AA3', reason + ' Falta: certificado. «Publicar en web» está desmarcada.'),
  ]]);
});
