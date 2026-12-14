import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  HEADERS,
  MIN_PHOTOS,
  OPTIONAL_HEADERS,
  buildHeaderMap,
  deriveIdentity,
  resolveBarrio,
  columnLetter,
  evaluateRow,
  parseDriveId,
  readRow,
  statusText,
  type DriveFacts,
  type HeaderError,
  type HeaderMap,
} from './rules';

const headerRow = [
  'DIRECCIÓN ', 'BARRIO ', 'VALOR', 'MT2', 'HABITACIONES', 'BAÑOS', ' Link Actempus', 'Notas', '',
  'Publicar en web', 'Disponibilidad', 'Calificación energética', 'Consumo (kWh/m² año)',
  'Emisiones (kg CO₂/m² año)', 'Certificado energético (enlace)', 'Carpeta fotos web (enlace)',
  'Estado / Respuesta web', 'URL FINAL', 'IBI', 'COMUNIDAD', 'Planta', 'Ascensor', 'Terraza', 'Garage',
  'Trastero', 'Orientacion', 'Porteria', 'Aire acondicionado', 'Calefaccion',
];

const UUID = '0f8fad5b-d9cb-469f-a165-70867728950e';

const FILE_ID = 'aBcDeFgHiJkLmNoPqRsTuVwXyZ012';
const FOLDER_ID = 'zYxWvUtSrQpOnMlKjIhGfEdCbA987';

type Cells = Partial<Record<keyof typeof HEADERS | keyof typeof OPTIONAL_HEADERS, unknown>>;

function cellsFor(map: HeaderMap, patch: Cells = {}): unknown[] {
  const base: Cells = {
    address: 'Calle Ficticia 1',
    neighborhood: 'Ibiza',
    price: 250000,
    area: 80,
    rooms: 2,
    bathrooms: 1,
    link: `https://app.example.test/inmueble/${UUID}/`,
    publish: false,
    availability: 'Disponible',
    finalUrl: '',
    energyRating: 'C',
    energyConsumption: 120.5,
    energyEmissions: 25,
    certificate: `https://drive.google.com/file/d/${FILE_ID}/view?usp=sharing`,
    photosFolder: `https://drive.google.com/drive/folders/${FOLDER_ID}`,
    status: '',
  };
  const values = { ...base, ...patch };
  const row: unknown[] = [];
  for (const [key, value] of Object.entries(values)) {
    const index = map[key as keyof HeaderMap];
    if (index !== undefined) row[index] = value;
  }
  return row;
}

const okDrive: DriveFacts = { certificate: 'ok', photosFolder: 'ok', imageCount: MIN_PHOTOS };

test('header map trims padded headers and locates every required column', () => {
  const map = buildHeaderMap(headerRow);
  assert.equal(map.address, 0);
  assert.equal(map.link, 6);
  assert.equal(map.publish, 9);
  assert.equal(map.status, 16);
});

test('a header problem names the columns for the office', () => {
  assert.throws(() => buildHeaderMap([...headerRow.filter((h) => h.trim() !== 'VALOR'), 'Planta']), (error: HeaderError) => {
    assert.deepEqual(error.columns, ['VALOR', 'Planta']);
    return true;
  });
});

test('header map fails closed on a missing required header', () => {
  const missing = headerRow.filter((h) => h !== 'Carpeta fotos web (enlace)');
  assert.throws(() => buildHeaderMap(missing), /Carpeta fotos web \(enlace\)/);
});

test('header map fails closed on a required header duplicated after trimming', () => {
  assert.throws(() => buildHeaderMap([...headerRow, ' VALOR ']), /VALOR/);
});

test('header map ignores duplicates among headers it does not need', () => {
  assert.doesNotThrow(() => buildHeaderMap([...headerRow, 'Notas', '', '']));
});

test('drive links: accepted shapes', () => {
  assert.equal(parseDriveId(`https://drive.google.com/file/d/${FILE_ID}/view?usp=drive_link`, 'file'), FILE_ID);
  assert.equal(parseDriveId(`https://drive.google.com/file/d/${FILE_ID}`, 'file'), FILE_ID);
  assert.equal(parseDriveId(`https://drive.google.com/open?id=${FILE_ID}`, 'file'), FILE_ID);
  assert.equal(parseDriveId(`  ${FILE_ID}  `, 'file'), FILE_ID);
  assert.equal(parseDriveId(`https://drive.google.com/drive/folders/${FOLDER_ID}?usp=sharing`, 'folder'), FOLDER_ID);
  assert.equal(parseDriveId(`https://drive.google.com/drive/u/0/folders/${FOLDER_ID}`, 'folder'), FOLDER_ID);
  assert.equal(parseDriveId(`https://drive.google.com/open?id=${FOLDER_ID}`, 'folder'), FOLDER_ID);
  assert.equal(parseDriveId(FOLDER_ID, 'folder'), FOLDER_ID);
});

test('drive links: rejected shapes', () => {
  for (const value of [
    '', '   ', null, undefined, 42, true, 'pendiente',
    `https://drive.google.com/drive/folders/${FOLDER_ID}`,
    `https://evil.example/file/d/${FILE_ID}/view`,
    `https://drive.google.com.evil.example/file/d/${FILE_ID}/view`,
    `http://drive.google.com/file/d/${FILE_ID}/view`,
    `https://docs.google.com/document/d/${FILE_ID}/edit`,
    `https://drive.google.com/open?id=bad'id`,
    `${FILE_ID}' or '1'='1`,
  ]) {
    assert.equal(parseDriveId(value, 'file'), null, String(value));
  }
  assert.equal(parseDriveId(`https://drive.google.com/file/d/${FILE_ID}/view`, 'folder'), null);
});

test('a complete row is publishable', () => {
  const map = buildHeaderMap(headerRow);
  const fields = readRow(cellsFor(map), map);
  assert.deepEqual(evaluateRow(fields, okDrive).missing, []);
});

test('Disponibilidad and URL FINAL are required headers; feature columns and Contacto are optional', () => {
  assert.throws(() => buildHeaderMap(headerRow.filter((h) => h !== 'Disponibilidad')), /Disponibilidad/);
  assert.throws(() => buildHeaderMap(headerRow.filter((h) => h !== 'URL FINAL')), /URL FINAL/);
  const map = buildHeaderMap(headerRow.filter((h) => h !== 'Planta' && h !== 'Ascensor'));
  assert.equal(map.floor, undefined);
  assert.equal(map.contact, undefined);
  assert.equal(buildHeaderMap([...headerRow, ' Contacto ']).contact, headerRow.length);
  assert.throws(() => buildHeaderMap([...headerRow, 'Planta']), /Planta/);
  assert.deepEqual(evaluateRow(readRow(cellsFor(map), map), okDrive).missing, []);
});

test('availability: blank or unknown is missing; Disponible, Reservado and Vendido are valid', () => {
  const map = buildHeaderMap(headerRow);
  for (const value of ['', undefined, 'Pendiente', 'OK']) {
    const missing = evaluateRow(readRow(cellsFor(map, { availability: value }), map), okDrive).missing;
    const label = value ? 'disponibilidad (Disponible, Reservado o Vendido)' : 'disponibilidad';
    assert.deepEqual(missing.map((m) => [m.code, m.label]), [['availability', label]], String(value));
  }
  for (const [value, expected] of [['Disponible', 'available'], [' reservado ', 'reserved'], ['VENDIDO', 'sold']]) {
    const fields = readRow(cellsFor(map, { availability: value }), map);
    assert.equal(fields.availability, expected);
    assert.deepEqual(evaluateRow(fields, okDrive).missing, []);
  }
});

test('barrio table: known values resolve, unknown ones block', () => {
  assert.deepEqual(resolveBarrio('Ibiza'), { neighborhood: 'Ibiza', district: 'Retiro' });
  assert.deepEqual(resolveBarrio(' ibiza '), { neighborhood: 'Ibiza', district: 'Retiro' });
  assert.deepEqual(resolveBarrio('Salamanca'), { neighborhood: 'Barrio de Salamanca', district: 'Salamanca' });
  assert.deepEqual(resolveBarrio('Salamanca - Lista'), { neighborhood: 'Lista', district: 'Salamanca' });
  assert.deepEqual(resolveBarrio('salamanca-goya'), { neighborhood: 'Goya', district: 'Salamanca' });
  assert.deepEqual(resolveBarrio('Salamanca – Guindalera'), { neighborhood: 'Guindalera', district: 'Salamanca' });
  assert.deepEqual(resolveBarrio('Goya - Recoletos'), { neighborhood: 'Barrio de Salamanca', district: 'Salamanca' });
  assert.equal(resolveBarrio('Chamberí'), null);
  const map = buildHeaderMap(headerRow);
  const missing = evaluateRow(readRow(cellsFor(map, { neighborhood: 'Chamberí' }), map), okDrive).missing;
  assert.deepEqual(missing.map((m) => [m.code, m.label]), [['neighborhood_unknown', 'barrio (no está en la lista de la web)']]);
});

test('identity: URL FINAL id and route are reused exactly', () => {
  const map = buildHeaderMap(headerRow);
  const fields = readRow(cellsFor(map, {
    finalUrl: 'https://www.alfaropartners.es/inmuebles/ibiza-retiro-madrid-ap-l8v3/',
    neighborhood: 'Salamanca - Lista',
  }), map);
  assert.deepEqual(deriveIdentity(fields), { publicId: 'ap-l8v3', routeKey: 'ibiza-retiro-madrid-ap-l8v3' });
  const six = readRow(cellsFor(map, { finalUrl: 'https://x.test/inmuebles/lista-salamanca-madrid-ap-1a2b3c' }), map);
  assert.deepEqual(deriveIdentity(six), { publicId: 'ap-1a2b3c', routeKey: 'lista-salamanca-madrid-ap-1a2b3c' });
});

test('identity: without URL FINAL the id is ap- plus 6 hex of sha256(UUID)', () => {
  const map = buildHeaderMap(headerRow);
  const ibiza = deriveIdentity(readRow(cellsFor(map), map));
  assert.deepEqual(ibiza, { publicId: 'ap-c812e1', routeKey: 'ibiza-retiro-madrid-ap-c812e1' });
  const upper = deriveIdentity(readRow(cellsFor(map, { link: `https://app.example.test/x/${UUID.toUpperCase()}?tab=1` }), map));
  assert.equal(upper?.publicId, 'ap-c812e1');
  const salamanca = deriveIdentity(readRow(cellsFor(map, { neighborhood: 'Salamanca' }), map));
  assert.equal(salamanca?.routeKey, 'barrio-de-salamanca-madrid-ap-c812e1');
  const lista = deriveIdentity(readRow(cellsFor(map, { neighborhood: 'Salamanca - Lista' }), map));
  assert.equal(lista?.routeKey, 'lista-salamanca-madrid-ap-c812e1');
  for (const finalUrl of ['https://x.test/inmuebles/ibiza/', 'pendiente', 'https://x.test/pre/ibiza-ap-l8v3/']) {
    assert.equal(deriveIdentity(readRow(cellsFor(map, { finalUrl }), map))?.publicId, 'ap-c812e1', finalUrl);
  }
});

test('identity: a link without a UUID and no URL FINAL blocks the row', () => {
  const map = buildHeaderMap(headerRow);
  const fields = readRow(cellsFor(map, { link: 'https://www.example.test/ficha/1' }), map);
  assert.equal(deriveIdentity(fields), null);
  assert.deepEqual(evaluateRow(fields, okDrive).missing.map((m) => [m.code, m.label]), [['listing_id', 'Link Actempus (copia el enlace completo de la ficha)']]);
  const fixed = readRow(cellsFor(map, { link: 'https://www.example.test/ficha/1', finalUrl: 'https://x.test/inmuebles/ibiza-retiro-madrid-ap-l8v3/' }), map);
  assert.deepEqual(evaluateRow(fixed, okDrive).missing, []);
});

test('authored coverage waives energy and photos, never the certificate', () => {
  const map = buildHeaderMap(headerRow);
  const fields = readRow(cellsFor(map, {
    energyRating: '', energyConsumption: '', energyEmissions: '', certificate: '', photosFolder: '',
  }), map);
  const drive: DriveFacts = { certificate: 'missing', photosFolder: 'missing', imageCount: 0 };
  assert.deepEqual(evaluateRow(fields, drive, { energy: true, photos: true }).missing.map((m) => m.code), ['certificate']);
  assert.deepEqual(evaluateRow(fields, drive, { energy: true }).missing.map((m) => m.code), ['certificate', 'photos_folder']);
});

test('a blank cell is asked for; a wrong one says how to write it', () => {
  const map = buildHeaderMap(headerRow);
  const number = 'solo el número, sin puntos ni símbolos';
  const odd = 'esa cifra no parece correcta';
  const cases: [Partial<Record<keyof typeof HEADERS, unknown>>, string, string][] = [
    [{ address: '  ' }, 'address', 'dirección'],
    [{ neighborhood: undefined }, 'neighborhood', 'barrio'],
    [{ price: '' }, 'price', 'precio'],
    [{ price: '1.359.00€' }, 'price', `precio (${number})`],
    [{ price: 0 }, 'price', `precio (${odd})`],
    [{ price: 1359 }, 'price', `precio (${odd})`],
    [{ price: 1e21 }, 'price', `precio (${odd})`],
    [{ area: -1 }, 'area', `metros (${odd})`],
    [{ rooms: 1.5 }, 'rooms', `habitaciones (${odd})`],
    [{ rooms: '' }, 'rooms', 'habitaciones'],
    [{ bathrooms: 0 }, 'bathrooms', `baños (${odd})`],
    [{ energyRating: 'H' }, 'energy_rating', 'calificación energética (una letra de la A a la G)'],
    [{ energyRating: '' }, 'energy_rating', 'calificación energética'],
    [{ energyConsumption: '' }, 'energy_consumption', 'consumo'],
    [{ energyEmissions: 'n/d' }, 'energy_emissions', `emisiones (${number})`],
    [{ certificate: 'en trámite' }, 'certificate', 'certificado (pega el enlace del archivo de Drive)'],
    [{ certificate: '' }, 'certificate', 'certificado'],
    [{ photosFolder: 'fotos' }, 'photos_folder', 'carpeta de fotos (pega el enlace de la carpeta de Drive)'],
    [{ photosFolder: '' }, 'photos_folder', 'carpeta de fotos'],
  ];
  for (const [patch, code, label] of cases) {
    const drive: DriveFacts = {
      certificate: 'certificate' in patch ? 'missing' : 'ok',
      photosFolder: 'photosFolder' in patch ? 'missing' : 'ok',
      imageCount: 'photosFolder' in patch ? 0 : MIN_PHOTOS,
    };
    const { missing } = evaluateRow(readRow(cellsFor(map, patch), map), drive);
    assert.deepEqual(missing.map((m) => m.code), [code], JSON.stringify(patch));
    assert.equal(missing[0]!.label, label);
    assert.equal(missing[0]!.review, label.includes('(') ? true : undefined);
  }
});

test('zero rooms is valid (studio) but non-numeric rooms is not', () => {
  const map = buildHeaderMap(headerRow);
  assert.deepEqual(evaluateRow(readRow(cellsFor(map, { rooms: 0 }), map), okDrive).missing, []);
  const codes = evaluateRow(readRow(cellsFor(map, { rooms: '2' }), map), okDrive).missing.map((m) => m.code);
  assert.deepEqual(codes, ['rooms']);
});

test('energy rating accepts lower case and padding', () => {
  const map = buildHeaderMap(headerRow);
  assert.deepEqual(evaluateRow(readRow(cellsFor(map, { energyRating: ' g ' }), map), okDrive).missing, []);
});

test('drive access failures use their own codes and labels', () => {
  const map = buildHeaderMap(headerRow);
  const fields = readRow(cellsFor(map), map);
  const { missing } = evaluateRow(fields, { certificate: 'no_access', photosFolder: 'no_access', imageCount: 0 });
  assert.deepEqual(missing.map((m) => [m.code, m.label]), [
    ['certificate_no_access', 'certificado (la web no puede abrirlo: compártelo con su cuenta)'],
    ['photos_folder_no_access', 'carpeta de fotos (la web no puede abrirla: compártela con su cuenta)'],
  ]);
});

test('photos: 4 images are not enough, 5 are', () => {
  const map = buildHeaderMap(headerRow);
  const fields = readRow(cellsFor(map), map);
  const four = evaluateRow(fields, { ...okDrive, imageCount: 4 }).missing;
  assert.deepEqual(four.map((m) => [m.code, m.label]), [['photos', 'fotos (4 de 5)']]);
  assert.deepEqual(evaluateRow(fields, { ...okDrive, imageCount: 5 }).missing, []);
});

test('photos are not counted when the folder itself is unusable', () => {
  const map = buildHeaderMap(headerRow);
  const fields = readRow(cellsFor(map), map);
  const codes = evaluateRow(fields, { ...okDrive, photosFolder: 'missing', imageCount: 0 }).missing.map((m) => m.code);
  assert.deepEqual(codes, ['photos_folder']);
});

test('only a real box counts as checked or unchecked', () => {
  const map = buildHeaderMap(headerRow);
  assert.equal(readRow(cellsFor(map, { publish: true }), map).checked, true);
  for (const value of ['TRUE', 'true', 1, 'OK para publicar', undefined]) {
    const fields = readRow(cellsFor(map, { publish: value }), map);
    assert.deepEqual([fields.checked, fields.unchecked], [false, false], String(value));
  }
  assert.equal(readRow(cellsFor(map, { publish: false }), map).unchecked, true);
});

test('the four status texts of a row that is not on the site', () => {
  const missing = [{ code: 'price', label: 'precio (solo el número)', review: true as const }, { code: 'photos', label: 'fotos (4 de 5)' }];
  assert.equal(statusText(true, []), 'Lista. Saldrá en la próxima actualización.');
  assert.equal(statusText(true, missing), 'Conflicto: no sale en la web. Falta: fotos (4 de 5). Revisa: precio (solo el número).');
  assert.equal(statusText(false, []), 'Lista. Marca «Publicar en web» para que salga.');
  assert.equal(statusText(false, missing.slice(1)), 'Sin publicar. Falta: fotos (4 de 5).');
});

test('row reading tolerates ragged rows', () => {
  const map = buildHeaderMap(headerRow);
  const fields = readRow(['Calle Ficticia 1'], map);
  assert.equal(fields.link, '');
  assert.equal(fields.status, '');
  assert.equal(fields.checked, false);
});

test('column letters beyond Z', () => {
  assert.equal(columnLetter(0), 'A');
  assert.equal(columnLetter(25), 'Z');
  assert.equal(columnLetter(26), 'AA');
  assert.equal(columnLetter(30), 'AE');
  assert.equal(columnLetter(701), 'ZZ');
  assert.equal(columnLetter(702), 'AAA');
});
