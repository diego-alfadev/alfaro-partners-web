import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ibizaListing } from '../../src/data/listings/ibiza-ap-k7r2';
import { ibizaRetiroListing } from '../../src/data/listings/ibiza-retiro-ap-l8v3';
import { canPublishListing } from '../../src/lib/listings';
import {
  GENERIC_CONTACT,
  authoredCoverage,
  contactFor,
  featuresFor,
  floorLabel,
  sheetListing,
} from './listing';
import type { ManifestEntry } from './photos';
import { buildHeaderMap, deriveIdentity, readRow } from './rules';

const ADDRESS = 'Calle Ficticia 12, 3º D';
const UUID = '0f8fad5b-d9cb-469f-a165-70867728950e';
const CERT_ID = 'aBcDeFgHiJkLmNoPqRsTuVwXyZ012';
const FOLDER_ID = 'zYxWvUtSrQpOnMlKjIhGfEdCbA987';
const PHOTO_ID = 'pHoToFiLeIdFromDriveXyZ12345';
const MD5 = '9e107d9d372bb6826bd81d3542a419d6';

const headers = [
  'DIRECCIÓN', 'BARRIO', 'VALOR', 'MT2', 'HABITACIONES', 'BAÑOS', ' Link Actempus', 'IBI', 'COMUNIDAD',
  'Publicar en web', 'Disponibilidad', 'Calificación energética', 'Consumo (kWh/m² año)',
  'Emisiones (kg CO₂/m² año)', 'Certificado energético (enlace)', 'Carpeta fotos web (enlace)',
  'Estado / Respuesta web', 'URL FINAL', 'Planta', 'Ascensor', 'Terraza', 'Garage', 'Trastero', 'Orientacion',
  'Porteria', 'Aire acondicionado', 'Calefaccion', 'Contacto',
];
const map = buildHeaderMap(headers);

function row(patch: Record<string, unknown> = {}) {
  const values: Record<string, unknown> = {
    'DIRECCIÓN': ADDRESS, BARRIO: 'Ibiza', VALOR: 1049000, MT2: 88, HABITACIONES: 2, 'BAÑOS': 2,
    ' Link Actempus': `https://app.example.test/inmueble/${UUID}`, IBI: 1234.56, COMUNIDAD: 321,
    'Publicar en web': true, Disponibilidad: 'Reservado', 'Calificación energética': 'e',
    'Consumo (kWh/m² año)': 211, 'Emisiones (kg CO₂/m² año)': 44,
    'Certificado energético (enlace)': `https://drive.google.com/file/d/${CERT_ID}/view`,
    'Carpeta fotos web (enlace)': `https://drive.google.com/drive/folders/${FOLDER_ID}`,
    'Estado / Respuesta web': '', 'URL FINAL': '', Planta: '3º D', Ascensor: 'SI', Terraza: 'no', Garage: '',
    Trastero: true, Orientacion: 'Exterior sur', Porteria: 'Sí', 'Aire acondicionado': 'si', Calefaccion: 'Gas natural',
    Contacto: '',
    ...patch,
  };
  return readRow(headers.map((h) => values[h]), map);
}

function photos(count: number): ManifestEntry[] {
  return Array.from({ length: count }, (_, i) => {
    const name = `foto-${'abcdefghijklmno'[i]}`;
    return {
      order: i + 1, name, cover: i === 0, source: { id: `${PHOTO_ID}${i}`, md5Checksum: MD5 },
      large: { file: `${name}-large.webp`, width: 1800, height: 1200, bytes: 200_000 },
      compact: { file: `${name}-compact.webp`, width: 800, height: 533, bytes: 60_000 },
    };
  });
}

function build(patch: Record<string, unknown> = {}, count = 6) {
  const fields = row(patch);
  return sheetListing(fields, deriveIdentity(fields)!, photos(count));
}

test('maps a Sheet row to a public listing with constants and facts', () => {
  const listing = build();
  assert.equal(listing.publicId, 'ap-c812e1');
  assert.equal(listing.routeKey, 'ibiza-retiro-madrid-ap-c812e1');
  assert.equal(listing.supplier, 'arctempus');
  assert.equal(listing.transaction, 'sale');
  assert.equal(listing.propertyType, 'apartment');
  assert.equal(listing.availability, 'reserved');
  assert.deepEqual(listing.location, {
    displayName: 'Ibiza, Retiro, Madrid', neighborhood: 'Ibiza', district: 'Retiro', city: 'Madrid', precision: 'neighborhood',
  });
  assert.deepEqual(listing.price, { amount: 1049000, currency: 'EUR' });
  assert.deepEqual(listing.area, { squareMeters: 88, measurement: 'unspecified' });
  assert.deepEqual(listing.rooms, { bedrooms: 2, bathrooms: 2 });
  assert.deepEqual(listing.energy, { rating: 'E', consumptionKwhPerSquareMeterYear: 211, emissionsKgPerSquareMeterYear: 44 });
  assert.equal(canPublishListing(listing, { ready: true, blockers: [] }), true);
});

test('Vendido maps to sold and stays a listing', () => {
  assert.equal(build({ Disponibilidad: 'Vendido' }).availability, 'sold');
  assert.equal(build({ Disponibilidad: 'disponible' }).availability, 'available');
});

test('URL FINAL keeps the live identity even when BARRIO changes', () => {
  const listing = build({ 'URL FINAL': 'https://www.alfaropartners.es/inmuebles/ibiza-retiro-madrid-ap-q7w2/', BARRIO: 'Salamanca - Lista' });
  assert.equal(listing.publicId, 'ap-q7w2');
  assert.equal(listing.routeKey, 'ibiza-retiro-madrid-ap-q7w2');
  assert.equal(listing.location.neighborhood, 'Lista');
  assert.ok(listing.media.gallery.every((image) => image.large.url.startsWith('/inmuebles/media/ap-q7w2/')));
});

test('Salamanca without a barrio uses the district-wide name once', () => {
  const listing = build({ BARRIO: 'Salamanca' });
  assert.equal(listing.location.displayName, 'Barrio de Salamanca, Madrid');
  assert.equal(listing.routeKey, 'barrio-de-salamanca-madrid-ap-c812e1');
});

test('photos become the gallery in order, cover first, with templated alt and one scene', () => {
  const listing = build({}, 7);
  const { gallery, hero } = listing.media;
  assert.equal(gallery.length, 7);
  assert.equal(hero, gallery[0]);
  assert.deepEqual(gallery[0], {
    id: 'foto-a',
    alt: 'Fotografía 1 de 7 de la vivienda en Ibiza, Retiro',
    scene: 'circulation',
    large: { url: '/inmuebles/media/ap-c812e1/foto-a-large.webp', width: 1800, height: 1200 },
    compact: { url: '/inmuebles/media/ap-c812e1/foto-a-compact.webp', width: 800, height: 533 },
  });
  assert.ok(gallery.every((image) => image.scene === 'circulation'));
  assert.equal(listing.media.film, null);
  assert.equal(listing.media.virtualTour, null);
  assert.equal(listing.media.floorPlan, null);
  assert.equal(listing.media.reportImages, undefined);
});

test('editorial texts come only from the facts', () => {
  const { editorial } = build();
  assert.equal(editorial.title, 'Vivienda de 2 dormitorios en Ibiza, Retiro');
  assert.equal(editorial.summary, '88 m², 2 dormitorios y 2 baños en Ibiza, Retiro (Madrid).');
  assert.deepEqual(editorial.highlights, ['88 m²', '2 dormitorios', '2 baños']);
  assert.equal(editorial.introduction.title, 'La vivienda, en datos.');
  assert.equal(
    editorial.introduction.body,
    'Vivienda en venta en el barrio de Ibiza (Retiro, Madrid), con 88 m², 2 dormitorios y 2 baños. '
      + 'Dispone de ascensor, trastero, portería y aire acondicionado.',
  );
  const studio = build({ HABITACIONES: 0, 'BAÑOS': 1, MT2: 35.5, Ascensor: '', Trastero: '', Porteria: '', 'Aire acondicionado': '' }).editorial;
  assert.equal(studio.title, 'Estudio en Ibiza, Retiro');
  assert.equal(studio.summary, 'Estudio de 35,5 m² y 1 baño en Ibiza, Retiro (Madrid).');
  assert.deepEqual(studio.highlights, ['35,5 m²', 'Estudio', '1 baño']);
  assert.equal(studio.introduction.body, 'Vivienda en venta en el barrio de Ibiza (Retiro, Madrid), con 35,5 m², estudio y 1 baño.');
});

test('features: affirmative flags, a floor without the door, whitelisted orientation, free heating text dropped', () => {
  assert.deepEqual(build().features, [
    { label: 'Planta', value: '3ª' },
    { label: 'Ascensor', value: 'Sí' },
    { label: 'Trastero', value: 'Sí' },
    { label: 'Orientación', value: 'Exterior, sur' },
    { label: 'Portería', value: 'Sí' },
    { label: 'Aire acondicionado', value: 'Sí' },
  ]);
  assert.deepEqual(featuresFor({ heating: 'SI', garage: 'Sí', terrace: 'x' }), [
    { label: 'Terraza', value: 'Sí' }, { label: 'Garaje', value: 'Sí' }, { label: 'Calefacción', value: 'Sí' },
  ]);
  assert.deepEqual(featuresFor({ orientation: 'Calle Ficticia', elevator: 'pendiente' }), []);
  assert.equal(build({ Planta: '', Ascensor: '', Trastero: '', Orientacion: '', Porteria: '', 'Aire acondicionado': '' }).features, undefined);
});

test('floor labels', () => {
  assert.equal(floorLabel(4), '4ª');
  assert.equal(floorLabel(0), 'Bajo');
  assert.equal(floorLabel('2'), '2ª');
  assert.equal(floorLabel('5 D'), '5ª');
  assert.equal(floorLabel('1ª izq'), '1ª');
  assert.equal(floorLabel('Ático'), 'Ático');
  assert.equal(floorLabel('bajo b'), 'Bajo');
  assert.equal(floorLabel('entreplanta'), 'Entreplanta');
  for (const value of ['', 'Calle Mayor 3', 3.5, -1, '120', true]) assert.equal(floorLabel(value), null, String(value));
});

test('contact: generic team unless Contacto names a known contact', () => {
  assert.deepEqual(contactFor(''), GENERIC_CONTACT);
  assert.deepEqual(contactFor('Alguien Desconocido'), GENERIC_CONTACT);
  assert.deepEqual(contactFor(' augusto zeolite '), ibizaListing.contact);
  assert.deepEqual(GENERIC_CONTACT, ibizaRetiroListing.contact);
  assert.deepEqual(build({ Contacto: 'Augusto Zeolite' }).contact, ibizaListing.contact);
});

test('privacy: the public listing carries no address, IBI, community fee, UUID or Drive value', () => {
  const json = JSON.stringify(build({ Contacto: 'Augusto Zeolite' }));
  for (const secret of [ADDRESS, 'Ficticia', '1234.56', '321', UUID, UUID.slice(0, 8), CERT_ID, FOLDER_ID, PHOTO_ID, MD5, 'drive.google', 'app.example']) {
    assert.ok(!json.includes(secret), secret);
  }
  const keys = Object.keys(build()).sort();
  assert.deepEqual(keys, [
    'area', 'availability', 'contact', 'editorial', 'energy', 'features', 'location', 'media', 'price',
    'propertyType', 'publicId', 'rooms', 'routeKey', 'supplier', 'transaction',
  ]);
});

test('refuses rows that did not pass the minimum', () => {
  assert.throws(() => build({}, 4), /photos/);
  const fields = row({ VALOR: '1.359.00€' });
  assert.throws(() => sheetListing(fields, deriveIdentity(fields)!, photos(6)), /price/);
  const unknown = row({ BARRIO: 'Chamberí', 'URL FINAL': 'https://x.test/inmuebles/ibiza-retiro-madrid-ap-q7w2/' });
  assert.throws(() => sheetListing(unknown, deriveIdentity(unknown)!, photos(6)), /barrio/);
});

test('authored coverage counts authored energy and photos', () => {
  assert.deepEqual(authoredCoverage(ibizaRetiroListing), { energy: true, photos: true });
  assert.deepEqual(authoredCoverage(ibizaListing), { energy: false, photos: true });
});
