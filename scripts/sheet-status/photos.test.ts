import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { FileUnavailableError, HttpError, type DriveImage } from './google';
import {
  MAX_PHOTOS,
  MAX_SOURCE_BYTES,
  photoName,
  producePhotos,
  selectPhotos,
  transformImage,
  type PhotoSource,
} from './photos';

const OUTPUT_NAME = /^[a-z-]+-(large|compact)\.webp$/;
const HEIC_FIXTURE = join(import.meta.dirname, 'fixtures', 'synthetic-400x300-orientation6.heic');

const img = (id: string, name: string, extra: Partial<DriveImage> = {}): DriveImage => ({
  id,
  name,
  mimeType: 'image/jpeg',
  ...extra,
});

const ids = (files: DriveImage[]) => files.map((f) => f.id);

async function jpeg(width: number, height: number, options: { orientation?: number; gps?: boolean } = {}): Promise<Uint8Array> {
  let pipeline = sharp({ create: { width, height, channels: 3, background: { r: 180, g: 90, b: 40 } } });
  if (options.orientation) pipeline = pipeline.withMetadata({ orientation: options.orientation });
  if (options.gps) {
    pipeline = pipeline.withExif({
      IFD0: { Artist: 'SYNTHETIC-MARKER', Orientation: String(options.orientation ?? 1) },
      IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '40/1 25/1 0/1', GPSLongitudeRef: 'W', GPSLongitude: '3/1 42/1 0/1' },
    });
  }
  return new Uint8Array(await pipeline.jpeg().toBuffer());
}

async function withTempDir<T>(run: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'sheet-photos-test-'));
  try {
    return await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('cover is the file whose trimmed name starts with "principal", case-insensitive', () => {
  const { queue, cover } = selectPhotos([
    img('1', 'IMG_1.jpg'),
    img('2', '  PRINCIPAL salón.jpg'),
    img('3', 'a.jpg'),
  ]);
  assert.deepEqual(ids(queue), ['2', '3', '1']);
  assert.deepEqual(cover, { principal: true, position: 3 });
});

test('with several "principal" files the first by order wins', () => {
  const { queue } = selectPhotos([img('x', 'principal-2.jpg'), img('y', 'Principal-10.jpg'), img('z', 'principal-1.jpg')]);
  assert.deepEqual(ids(queue), ['z', 'x', 'y']);
});

test('without a "principal" file the cover is the first by order', () => {
  const { queue, cover } = selectPhotos([img('b', 'b.jpg'), img('a', 'A.jpg'), img('p', 'foto principal.jpg')]);
  assert.deepEqual(ids(queue), ['a', 'b', 'p']);
  assert.deepEqual(cover, { principal: false, position: 1 });
});

test('order is numeric-aware and case-insensitive, ties broken by file id', () => {
  const { queue } = selectPhotos([
    img('k3', 'IMG_10.jpg'),
    img('k2', 'img_2.jpg'),
    img('k1', 'IMG_1.jpg'),
    img('t2', 'Same.jpg'),
    img('t1', 'same.jpg'),
  ]);
  assert.deepEqual(ids(queue), ['k1', 'k2', 'k3', 't1', 't2']);
});

test('the queue is capped at 15 after placing the cover first', () => {
  const files = Array.from({ length: 20 }, (_, i) => img(`f${i + 1}`, `IMG_${i + 1}.jpg`));
  files.push(img('cover', 'principal.jpg'));
  const { queue, listed } = selectPhotos(files);
  assert.equal(listed, 21);
  assert.equal(queue.length, MAX_PHOTOS);
  assert.equal(queue[0]!.id, 'cover');
  assert.equal(queue.at(-1)!.id, 'f14');
});

test('files above 50 MB are skipped before download, after the cap, without backfill', () => {
  const files = Array.from({ length: 16 }, (_, i) => img(`f${i + 1}`, `IMG_${i + 1}.jpg`, { size: 1000 }));
  files[1] = img('big', 'IMG_2.jpg', { size: MAX_SOURCE_BYTES + 1 });
  const { queue, tooLarge } = selectPhotos(files);
  assert.deepEqual(ids(tooLarge), ['big']);
  assert.equal(queue.length, MAX_PHOTOS - 1);
  assert.ok(!ids(queue).includes('f16'));
  assert.ok(!ids(queue).includes('big'));
});

test('photo names follow position: foto-a … foto-o', () => {
  assert.equal(photoName(0), 'foto-a');
  assert.equal(photoName(14), 'foto-o');
  assert.throws(() => photoName(15));
});

test('transform orients, strips EXIF/GPS and never upscales a small source', async () => {
  const source = await jpeg(400, 300, { orientation: 6, gps: true });
  const before = await sharp(source).metadata();
  assert.ok(before.exif && before.exif.includes('SYNTHETIC-MARKER'), 'fixture must carry EXIF to prove the strip');
  const { large, compact } = await transformImage(source, 'image/jpeg');
  for (const variant of [large, compact]) {
    assert.equal(variant.width, 300);
    assert.equal(variant.height, 400);
    assert.equal(variant.data.length, variant.bytes);
    const meta = await sharp(variant.data).metadata();
    assert.equal(meta.format, 'webp');
    assert.equal(meta.width, 300);
    assert.equal(meta.height, 400);
    assert.equal(meta.exif, undefined);
    assert.equal(meta.xmp, undefined);
    assert.equal(meta.orientation, undefined);
  }
});

test('transform resizes a wide source to 1800 and 800 with proportional height', async () => {
  const { large, compact } = await transformImage(await jpeg(2400, 1600), 'image/jpeg');
  assert.deepEqual([large.width, large.height], [1800, 1200]);
  assert.deepEqual([compact.width, compact.height], [800, 533]);
  assert.ok(compact.bytes < large.bytes);
});

test('a rotated phone photo is oriented before it is resized', async () => {
  const { large, compact } = await transformImage(await jpeg(2400, 1600, { orientation: 6 }), 'image/jpeg');
  assert.deepEqual([large.width, large.height], [1200, 1800]);
  assert.deepEqual([compact.width, compact.height], [533, 800]);
});

test('a tall portrait is bounded by its long side, so it never outweighs a landscape photo', async () => {
  const { large, compact } = await transformImage(await jpeg(1800, 3200), 'image/jpeg');
  assert.deepEqual([large.width, large.height], [1013, 1800]);
  assert.deepEqual([compact.width, compact.height], [450, 800]);
});

test('HEIC decodes through heic-decode, keeps its orientation and yields both variants', async () => {
  const { large, compact } = await transformImage(new Uint8Array(await readFile(HEIC_FIXTURE)), 'image/heic');
  for (const variant of [large, compact]) {
    assert.deepEqual([variant.width, variant.height], [300, 400]);
    const meta = await sharp(variant.data).metadata();
    assert.equal(meta.format, 'webp');
    assert.equal(meta.hasAlpha, false);
    assert.equal(meta.exif, undefined);
  }
});

test('transform rejects bytes that are not an image', async () => {
  await assert.rejects(transformImage(new Uint8Array([1, 2, 3, 4]), 'image/jpeg'));
  await assert.rejects(transformImage(new Uint8Array(64), 'image/heic'));
});

function fakeSource(files: DriveImage[], content: Record<string, Uint8Array | Error>): PhotoSource & { downloads: string[] } {
  const downloads: string[] = [];
  return {
    downloads,
    listImages: async () => files,
    download: async (id) => {
      downloads.push(id);
      const value = content[id];
      if (value instanceof Error) throw value;
      if (!value) throw new Error(`unexpected download ${id}`);
      return value;
    },
  };
}

test('producePhotos skips failures, keeps order and assigns contiguous names', async () => {
  const good = await jpeg(1000, 750);
  const files = [
    img('c', 'principal.jpg'),
    img('d1', 'IMG_1.jpg'),
    img('d2', 'IMG_2.jpg'),
    img('d3', 'IMG_3.jpg', { size: MAX_SOURCE_BYTES + 1 }),
    img('d4', 'IMG_4.jpg', { md5Checksum: 'md5-d4' }),
  ];
  const source = fakeSource(files, {
    c: good,
    d1: new FileUnavailableError('drive download', 403, 'forbidden'),
    d2: new Uint8Array([0, 1, 2, 3]),
    d4: good,
  });
  await withTempDir(async (dir) => {
    const result = await producePhotos(source, 'folder', dir);
    assert.deepEqual(source.downloads, ['c', 'd1', 'd2', 'd4']);
    assert.equal(result.listed, 5);
    assert.equal(result.produced, 2);
    assert.deepEqual(result.skipped, { no_access: 1, decode_failed: 1, too_large: 1 });
    assert.deepEqual(result.photos.map((p) => [p.order, p.name, p.cover, p.source.id]), [
      [1, 'foto-a', true, 'c'],
      [2, 'foto-b', false, 'd4'],
    ]);
    assert.deepEqual(result.photos[1]!.source, { id: 'd4', md5Checksum: 'md5-d4' });
    const written = (await readdir(dir)).sort();
    assert.deepEqual(written, ['foto-a-compact.webp', 'foto-a-large.webp', 'foto-b-compact.webp', 'foto-b-large.webp']);
    for (const file of written) assert.match(file, OUTPUT_NAME);
    const first = result.photos[0]!;
    assert.deepEqual([first.large.file, first.large.width, first.large.height], ['foto-a-large.webp', 1000, 750]);
    assert.deepEqual([first.compact.file, first.compact.width, first.compact.height], ['foto-a-compact.webp', 800, 600]);
    assert.equal((await readFile(join(dir, first.large.file))).length, first.large.bytes);
  });
});

test('producePhotos marks the first produced photo as cover when the chosen cover is skipped', async () => {
  const good = await jpeg(900, 600);
  const source = fakeSource([img('c', 'principal.jpg'), img('d', 'IMG_1.jpg')], {
    c: new FileUnavailableError('drive download', 404, ''),
    d: good,
  });
  await withTempDir(async (dir) => {
    const result = await producePhotos(source, 'folder', dir);
    assert.deepEqual(result.photos.map((p) => [p.name, p.cover, p.source.id]), [['foto-a', true, 'd']]);
    assert.deepEqual(result.cover, { principal: true, position: 2 });
    assert.equal(result.coverProduced, false);
  });
});

test('producePhotos lets abort-class errors propagate', async () => {
  const source = fakeSource([img('a', 'a.jpg')], { a: new HttpError('drive download', 429, 'rateLimitExceeded') });
  await withTempDir(async (dir) => {
    await assert.rejects(producePhotos(source, 'folder', dir), HttpError);
  });
});

test('producePhotos never writes Drive names into the output', async () => {
  const source = fakeSource([img('a', 'Calle Mayor 12 3ºB.jpg')], { a: await jpeg(500, 400) });
  await withTempDir(async (dir) => {
    const result = await producePhotos(source, 'folder', dir);
    assert.equal(result.produced, 1);
    const written = await readdir(dir);
    assert.ok(written.every((name) => OUTPUT_NAME.test(name)));
    assert.doesNotMatch(JSON.stringify(result), /Calle|Mayor/);
  });
});
