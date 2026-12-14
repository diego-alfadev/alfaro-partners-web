import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { authoredListingEntries } from '../../src/data/listings';
import { HttpError } from './google';
import { header, heic, ibizaRow, firstVisit, row } from './office-fixtures';
import { authoredIndex } from './plan';
import { publishBuild, type BuildOptions } from './publish-build';

async function setup(body: (o: BuildOptions, dir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'publish-build-'));
  try {
    await body({
      media: join(dir, 'media'), outFile: join(dir, 'out', 'listings.json'), site: firstVisit, baseline: ['ap-l8v3'],
      authored: authoredIndex(authoredListingEntries), budget: 10 * 1024 * 1024,
      source: {
        batchGet: async () => [[header, ibizaRow(), row()]],
        fileAccess: async () => 'ok',
        countImages: async () => 5,
        listImages: async () => Array.from({ length: 5 }, (_, i) => ({ id: String(i), name: `${i}.heic`, mimeType: 'image/heic' })),
        download: async () => heic,
      },
    }, dir);
  } finally { await rm(dir, { recursive: true, force: true }); }
}

const down = async () => { throw new HttpError('test', 503, 'backendError'); };

test('a failure while reading leaves the previous catalogue and photos as they were', async () => {
  const breaks: ((o: BuildOptions) => void)[] = [
    (o) => { o.source.batchGet = down; }, (o) => { o.source.fileAccess = down; }, (o) => { o.source.download = down; },
    (o) => { o.site = { ...o.site, catalogue: down }; }, (o) => { o.site = { ...o.site, catalogue: async () => ({ version: 2 }) }; },
  ];
  for (const apply of breaks) {
    await setup(async (o, dir) => {
      await mkdir(join(o.media, 'ap-old1'), { recursive: true });
      await mkdir(join(dir, 'out'));
      await writeFile(o.outFile, 'previous');
      apply(o);
      await assert.rejects(publishBuild(o));
      assert.equal(await readFile(o.outFile, 'utf8'), 'previous');
      assert.deepEqual([(await readdir(dir)).sort(), await readdir(o.media), await readdir(join(dir, 'out'))], [['media', 'out'], ['ap-old1'], ['listings.json']]);
    });
  }
});

test('a published photo that comes back damaged stops the run instead of replacing the good one', async () => {
  await setup(async (o) => {
    const { catalogue } = await publishBuild(o);
    o.source.batchGet = async () => [[header, ibizaRow(), row({ certificate: '' })]];
    o.site = { catalogue: async () => structuredClone({ version: 1, ...catalogue }), file: async () => new TextEncoder().encode('<html>') };
    await assert.rejects(publishBuild(o));
    assert.deepEqual(await readdir(o.media), ['ap-6316e0']);
  });
});

test('refuses a photo folder that holds anything else, before reading the Sheet', async () => {
  await setup(async (o) => {
    await mkdir(join(o.media, 'pages'), { recursive: true });
    o.source.batchGet = async () => assert.fail('must not read');
    await assert.rejects(publishBuild(o), /photo folder/);
    assert.deepEqual(await readdir(o.media), ['pages']);
  });
});
