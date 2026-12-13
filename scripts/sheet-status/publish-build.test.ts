import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { ibizaRetiroListing } from '../../src/data/listings/ibiza-retiro-ap-l8v3';
import { parseSheetListings } from '../../src/lib/generated-intake';
import { HttpError, type DriveImage } from './google';
import type { AuthoredInfo } from './plan';
import { publishBuild, type BuildSource } from './publish-build';

const headers = [
  'DIRECCIÓN', 'BARRIO', 'VALOR', 'MT2', 'HABITACIONES', 'BAÑOS', ' Link Actempus', 'Publicar en web', 'Disponibilidad',
  'Calificación energética', 'Consumo (kWh/m² año)', 'Emisiones (kg CO₂/m² año)', 'Certificado energético (enlace)',
  'Carpeta fotos web (enlace)', 'Estado / Respuesta web', 'URL FINAL', 'IBI', 'COMUNIDAD',
];
const ADDRESS = 'Calle Ficticia 12, 3º D';
const UUIDS = ['0f8fad5b-d9cb-469f-a165-70867728950e', '7c9e6679-7425-40de-944b-e07fc1f90ae7'];
const CERT = 'cErTiFiCaTeFiLeIdXyZ0123456';
const FOLDERS = ['fOlDeRoNeIdAbCdEfGhIjKlMnOp', 'fOlDeRtWoIdAbCdEfGhIjKlMnOp'];
const PHOTO_PREFIX = 'pHoToIdFromDrive';

function row(index: number, patch: Record<string, unknown> = {}): unknown[] {
  const values: Record<string, unknown> = {
    'DIRECCIÓN': ADDRESS, BARRIO: 'Ibiza', VALOR: 750000, MT2: 90, HABITACIONES: 3, 'BAÑOS': 2,
    ' Link Actempus': `https://app.example.test/x/${UUIDS[index]}`, 'Publicar en web': true, Disponibilidad: 'Disponible',
    'Calificación energética': 'C', 'Consumo (kWh/m² año)': 90, 'Emisiones (kg CO₂/m² año)': 18,
    'Certificado energético (enlace)': CERT, 'Carpeta fotos web (enlace)': FOLDERS[index], 'URL FINAL': '',
    IBI: 987.65, COMUNIDAD: 145, ...patch,
  };
  return headers.map((h) => values[h]);
}

let jpegBytes: Uint8Array | undefined;
async function jpeg(): Promise<Uint8Array> {
  jpegBytes ??= new Uint8Array(await sharp({ create: { width: 60, height: 40, channels: 3, background: { r: 120, g: 90, b: 60 } } }).jpeg().toBuffer());
  return jpegBytes;
}

function source(rows: unknown[][], failFolder?: string): BuildSource {
  const listImages = async (folderId: string): Promise<DriveImage[]> => {
    if (folderId === failFolder) throw new HttpError('drive listing', 503, 'backendError');
    return Array.from({ length: 5 }, (_, i) => ({ id: `${PHOTO_PREFIX}${folderId.slice(0, 4)}${i}`, name: `IMG_${i}.jpg`, mimeType: 'image/jpeg' }));
  };
  return {
    batchGet: async () => [rows],
    fileAccess: async () => 'ok',
    countImages: async (folderId) => (await listImages(folderId)).length,
    listImages,
    download: async () => jpeg(),
  };
}

const authored = new Map<string, AuthoredInfo>([['ap-l8v3', { listing: ibizaRetiroListing, ready: true }]]);

async function withTemp(run: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'sheet-publish-build-test-'));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('builds listings and media, replaces a previous run, and logs nothing private', async () => {
  await withTemp(async (dir) => {
    const media = join(dir, 'media');
    const outFile = join(dir, 'out', 'sheet-listings.json');
    const lines: string[] = [];
    const options = {
      source: source([headers, row(0), row(1)]), media, outFile, authored, approved: ['ap-l8v3'], log: (l: string) => lines.push(l),
    };
    const first = await publishBuild(options);
    assert.equal(first.written, true);
    const second = await publishBuild(options);
    assert.equal(second.written, true);

    const raw = await readFile(outFile, 'utf8');
    const listings = parseSheetListings(JSON.parse(raw));
    assert.deepEqual(listings.map((l) => l.publicId), ['ap-c812e1', 'ap-6316e0']);
    assert.deepEqual((await readdir(media)).sort(), ['ap-6316e0', 'ap-c812e1']);
    assert.equal((await readdir(join(media, 'ap-c812e1'))).length, 10);
    assert.deepEqual((await readdir(dir)).sort(), ['media', 'out']);
    assert.deepEqual((await readdir(join(dir, 'out'))), ['sheet-listings.json']);

    assert.deepEqual(first.diff.withdraw, [{ publicId: 'ap-l8v3', reason: 'no Sheet row has this id in URL FINAL' }]);
    const log = lines.join('\n');
    assert.match(log, /WITHDRAW ap-l8v3/);
    for (const secret of [ADDRESS, 'Ficticia', ...UUIDS, CERT, ...FOLDERS, PHOTO_PREFIX, '750000', '750.000', '987.65', 'drive.google', 'app.example']) {
      assert.ok(!log.includes(secret), `log leaks ${secret}`);
      assert.ok(!raw.includes(secret) || secret === '750000', `file leaks ${secret}`);
    }
  });
});

test('a Drive 5xx aborts before anything is written or replaced', async () => {
  await withTemp(async (dir) => {
    const media = join(dir, 'media');
    const outFile = join(dir, 'out', 'sheet-listings.json');
    await mkdir(join(media, 'ap-old1'), { recursive: true });
    await writeFile(join(media, 'ap-old1', 'foto-a-large.webp'), 'old');
    await mkdir(join(dir, 'out'));
    await writeFile(outFile, 'previous catalogue');
    await assert.rejects(
      publishBuild({ source: source([headers, row(0), row(1)], FOLDERS[1]), media, outFile, authored, approved: [], log: () => {} }),
      HttpError,
    );
    assert.equal(await readFile(outFile, 'utf8'), 'previous catalogue');
    assert.deepEqual(await readdir(media), ['ap-old1']);
    assert.deepEqual((await readdir(dir)).sort(), ['media', 'out']);
    assert.deepEqual(await readdir(join(dir, 'out')), ['sheet-listings.json']);
  });
});

test('a Sheet read failure aborts before touching anything', async () => {
  await withTemp(async (dir) => {
    const failing: BuildSource = { ...source([]), batchGet: async () => { throw new HttpError('sheet read', 429, 'rateLimitExceeded'); } };
    await assert.rejects(publishBuild({ source: failing, media: join(dir, 'media'), outFile: join(dir, 'x.json'), authored, approved: [] }), HttpError);
    assert.deepEqual(await readdir(dir), []);
  });
});

test('diff only reads and prints, never writes or downloads', async () => {
  await withTemp(async (dir) => {
    const lines: string[] = [];
    const src = source([headers, row(0)]);
    src.download = async () => {
      throw new Error('must not download');
    };
    const result = await publishBuild({ source: src, media: null, outFile: join(dir, 'x.json'), authored, approved: ['ap-l8v3'], log: (l) => lines.push(l) });
    assert.equal(result.written, false);
    assert.deepEqual(result.diff.publish.map((p) => p.identity!.publicId), ['ap-c812e1']);
    assert.deepEqual(await readdir(dir), []);
    assert.match(lines.join('\n'), /WITHDRAW ap-l8v3/);
  });
});

test('a row whose photos mostly fail is dropped, not published with fewer than 5', async () => {
  await withTemp(async (dir) => {
    const src = source([headers, row(0)]);
    let calls = 0;
    src.download = async () => (++calls <= 1 ? jpeg() : new Uint8Array([1, 2, 3]));
    const result = await publishBuild({ source: src, media: join(dir, 'media'), outFile: join(dir, 'x.json'), authored, approved: [], log: () => {} });
    assert.equal(result.diff.publish.length, 0);
    assert.deepEqual(parseSheetListings(JSON.parse(await readFile(join(dir, 'x.json'), 'utf8'))), []);
    assert.deepEqual(await readdir(join(dir, 'media')), []);
  });
});

test('refuses a media folder that holds anything but listing folders, before reading the Sheet', async () => {
  await withTemp(async (dir) => {
    const media = join(dir, 'src');
    await mkdir(join(media, 'pages'), { recursive: true });
    let read = false;
    const src = source([headers, row(0)]);
    src.batchGet = async () => {
      read = true;
      return [[headers, row(0)]];
    };
    await assert.rejects(publishBuild({ source: src, media, outFile: join(dir, 'x.json'), authored, approved: [] }), /AP_SHEET_MEDIA_DIR/);
    assert.equal(read, false);
    assert.deepEqual(await readdir(media), ['pages']);
    await writeFile(join(dir, 'file'), 'x');
    await assert.rejects(publishBuild({ source: src, media: join(dir, 'file'), outFile: join(dir, 'x.json'), authored, approved: [] }), /AP_SHEET_MEDIA_DIR/);
  });
});

test('the office can mark an existing authored listing sold without withdrawing it', async () => {
  await withTemp(async (dir) => {
    const outFile = join(dir, 'listings.json');
    const src = source([headers, row(0, {
      'URL FINAL': 'https://alfaropartners.es/inmuebles/ibiza-retiro-madrid-ap-l8v3/',
      Disponibilidad: 'Vendido',
    })]);
    const output = await publishBuild({
      source: src, media: join(dir, 'media'), outFile, authored, approved: ['ap-l8v3'], log: () => {},
    });
    assert.equal(output.diff.withdraw.length, 0);
    assert.deepEqual(JSON.parse(await readFile(outFile, 'utf8')).authoredAvailability, { 'ap-l8v3': 'sold' });
  });
});
