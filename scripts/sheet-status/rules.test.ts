import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  HEADERS,
  MIN_PHOTOS,
  buildHeaderMap,
  columnLetter,
  evaluateRow,
  parseDriveId,
  readRow,
  statusText,
  type DriveFacts,
  type HeaderMap,
} from './rules';

const headerRow = [
  'DIRECCIÓN ', 'BARRIO ', 'VALOR', 'MT2', 'HABITACIONES', 'BAÑOS', ' Link Actempus', 'Notas', '',
  'Publicar en web', 'Disponibilidad', 'Calificación energética', 'Consumo (kWh/m² año)',
  'Emisiones (kg CO₂/m² año)', 'Certificado energético (enlace)', 'Carpeta fotos web (enlace)',
  'Estado / Respuesta web',
];

const FILE_ID = 'aBcDeFgHiJkLmNoPqRsTuVwXyZ012';
const FOLDER_ID = 'zYxWvUtSrQpOnMlKjIhGfEdCbA987';

function cellsFor(map: HeaderMap, patch: Partial<Record<keyof typeof HEADERS, unknown>> = {}): unknown[] {
  const base: Partial<Record<keyof typeof HEADERS, unknown>> = {
    address: 'Calle Ficticia 1',
    neighborhood: 'Barrio Ejemplo',
    price: 250000,
    area: 80,
    rooms: 2,
    bathrooms: 1,
    link: 'https://example.test/ficha/1',
    publish: false,
    energyRating: 'C',
    energyConsumption: 120.5,
    energyEmissions: 25,
    certificate: `https://drive.google.com/file/d/${FILE_ID}/view?usp=sharing`,
    photosFolder: `https://drive.google.com/drive/folders/${FOLDER_ID}`,
    status: '',
  };
  const values = { ...base, ...patch };
  const row: unknown[] = [];
  for (const [key, value] of Object.entries(values)) row[map[key as keyof typeof HEADERS]] = value;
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

test('a complete row is publishable and Disponibilidad is not required', () => {
  const map = buildHeaderMap(headerRow.filter((h) => h !== 'Disponibilidad'));
  const fields = readRow(cellsFor(map), map);
  assert.deepEqual(evaluateRow(fields, okDrive).missing, []);
});

test('each missing field reports its code and Spanish label', () => {
  const map = buildHeaderMap(headerRow);
  const cases: [Partial<Record<keyof typeof HEADERS, unknown>>, string, string][] = [
    [{ address: '  ' }, 'address', 'dirección'],
    [{ neighborhood: undefined }, 'neighborhood', 'barrio'],
    [{ price: 0 }, 'price', 'precio'],
    [{ price: '250.000 €' }, 'price', 'precio'],
    [{ area: -1 }, 'area', 'metros'],
    [{ rooms: '' }, 'rooms', 'habitaciones'],
    [{ bathrooms: 0 }, 'bathrooms', 'baños'],
    [{ energyRating: 'H' }, 'energy_rating', 'calificación energética'],
    [{ energyRating: '' }, 'energy_rating', 'calificación energética'],
    [{ energyConsumption: -3 }, 'energy_consumption', 'consumo'],
    [{ energyEmissions: 'n/d' }, 'energy_emissions', 'emisiones'],
    [{ certificate: 'en trámite' }, 'certificate', 'certificado'],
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
    ['certificate_no_access', 'certificado sin acceso'],
    ['photos_folder_no_access', 'carpeta de fotos sin acceso'],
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

test('only boolean true counts as checked', () => {
  const map = buildHeaderMap(headerRow);
  assert.equal(readRow(cellsFor(map, { publish: true }), map).checked, true);
  for (const value of ['TRUE', 'true', 1, 'OK para publicar', undefined]) {
    assert.equal(readRow(cellsFor(map, { publish: value }), map).checked, false, String(value));
  }
});

test('the four status texts', () => {
  assert.equal(statusText(true, []), 'Lista para publicar. La publicación automática aún no está activa.');
  assert.equal(statusText(true, ['barrio', 'fotos (4 de 5)']), 'No puede salir en la web: falta barrio, fotos (4 de 5).');
  assert.equal(statusText(false, []), 'Lista. Marca «Publicar en web» para que salga.');
  assert.equal(statusText(false, ['consumo', 'emisiones']), 'Para publicar falta: consumo, emisiones.');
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
