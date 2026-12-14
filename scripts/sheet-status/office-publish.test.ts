import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { IBIZA, LINKS, OTHER, SALE, cellOf, header, heic, ibizaRow, row } from './office-fixtures';
import { HttpError } from './google';
import { SITE_BYTES, WithdrawalRefused, buildOfficeSite, runOffice, type OfficeOptions } from './office-publish';
import { pageUrl } from './plan';
import { HEADERS, columnLetter, type HeaderKey } from './rules';

interface World {
  rows: unknown[][];
  /** The control tab; null when the office does not have it. */
  summary: Map<string, string> | null;
  /** Everything visitors can open, by path. */
  site: Map<string, Uint8Array>;
  events: string[];
  withdrawals: string[];
  dir: string;
  run(patch?: Partial<OfficeOptions>): Promise<void>;
  options: OfficeOptions;
  status(index: number): unknown;
  set(index: number, patch: Partial<Record<HeaderKey, unknown>>): void;
  pages(): string[];
  record(): { authored: string[]; authoredFacts: Record<string, { price: { amount: number } }>; listings: { publicId: string; price: { amount: number } }[] };
}

const keys = Object.keys(HEADERS) as HeaderKey[];
const text = (bytes: Uint8Array) => Buffer.from(bytes).toString();

/** An offline office: the Sheet, the live site and the server behave like the real ones between runs. */
async function office(rows: unknown[][], body: (w: World) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'office-case-'));
  const dist = join(dir, 'dist');
  const w = {
    dir, rows: [header, ...rows], summary: new Map(), site: new Map(), events: [], withdrawals: [],
    status: (index: number) => cellOf(w.rows[index]!, 'status'),
    set(index: number, patch: Partial<Record<HeaderKey, unknown>>) { for (const [key, value] of Object.entries(patch)) w.rows[index]![keys.indexOf(key as HeaderKey)] = value; },
    pages: () => [...w.site.keys()].filter((path) => /^\/inmuebles\/[^/]+-ap-/.test(path)).map((path) => path.split('/')[2]!).sort(),
    record: () => JSON.parse(text(w.site.get('/inmuebles/publicadas.json')!)),
    run: (patch = {}) => runOffice({ ...w.options, ...patch }),
  } as unknown as World;
  w.options = {
    apply: true, media: join(dir, 'photos'), outFile: join(dir, 'input.json'), dist, now: () => new Date('2026-12-13T20:30:00Z'),
    source: {
      async batchGet() { return [structuredClone(w.rows)]; },
      async batchUpdate(data) {
        const tab = data[0]!.range.startsWith("'Actualización web'");
        if (tab && !w.summary) throw new HttpError('sheet write', 400, 'INVALID_ARGUMENT');
        for (const { range, values } of data) {
          if (tab) for (const [label, value] of values) w.summary!.set(label!, value!);
          else {
            const [, letters, n] = range.match(/!([A-Z]+)(\d+)$/)!;
            w.rows[Number(n) - 1]![header.findIndex((_, i) => columnLetter(i) === letters)] = values[0]![0];
          }
        }
        w.events.push(tab ? 'summary' : `rows:${data.length}`);
        return data.length;
      },
      async fileAccess() { return 'ok'; },
      async countImages() { return 5; },
      async listImages() { return Array.from({ length: 5 }, (_, i) => ({ id: String(i), name: `Ficticia${i}.heic`, mimeType: 'image/heic' })); },
      async download() { return heic; },
    },
    site: {
      async catalogue() { return w.site.has('/inmuebles/publicadas.json') ? w.record() : null; },
      async file(path) {
        return w.site.get(path) ?? null;
      },
    },
    async build() {
      w.events.push('build');
      await rm(dist, { recursive: true, force: true });
      const input = JSON.parse(await readFile(w.options.outFile, 'utf8'));
      const put = async (path: string, content: string) => {
        await mkdir(join(dist, path, '..'), { recursive: true });
        await writeFile(join(dist, path), content);
      };
      await put('inmuebles/index.html', 'catalogue');
      await put('inmuebles/publicadas.json', JSON.stringify(input));
      if (input.authored.includes('ap-l8v3')) await put(`inmuebles/${IBIZA}/index.html`, 'page');
      for (const { routeKey } of input.listings) await put(`inmuebles/${routeKey}/index.html`, 'page');
      if (input.listings.length) await cp(w.options.media, join(dist, 'inmuebles/media'), { recursive: true });
    },
    async upload(withdrawals) {
      w.events.push('upload');
      w.withdrawals = withdrawals;
      const next = new Map<string, Uint8Array>();
      for (const file of await readdir(dist, { recursive: true, withFileTypes: true })) {
        if (file.isFile()) next.set(join(file.parentPath, file.name).slice(dist.length), await readFile(join(file.parentPath, file.name)));
      }
      const record = w.site.has('/inmuebles/publicadas.json') ? w.record() : null;
      const live = record && [...record.authored, ...record.listings.map(({ publicId }) => publicId)];
      for (const route of w.pages()) {
        if (live && !live.some((id) => route.endsWith(`-${id}`))) continue;
        if (!next.has(`/inmuebles/${route}/index.html`) && !withdrawals.includes(route)) throw new WithdrawalRefused();
      }
      w.site = next;
    },
  };
  w.site.set(`/inmuebles/${IBIZA}/index.html`, Buffer.from('page'));
  try { await body(w); } finally { await rm(dir, { recursive: true, force: true }); }
}

const otherRow = (patch = {}) => row({ link: LINKS[0], ...patch });

test('activation with the Sheet as it is today: Ibiza stays, complete rows go out and each row gets its answer', async () => {
  await office([
    ibizaRow({ publish: '', availability: '', certificate: '' }), row(), otherRow({ price: '1.359.00€' }),
    row({ link: '', publish: '', price: '' }),
  ], async (w) => {
    await w.run();
    assert.deepEqual(w.events, ['build', 'upload', 'rows:5', 'summary']);
    assert.deepEqual(w.pages(), [SALE, IBIZA]);
    assert.equal(w.record().authoredFacts['ap-l8v3']!.price.amount, 1049000, 'a row in conflict does not change its page');
    assert.equal(w.status(1), 'Conflicto: sigue publicada, pero «Publicar en web» no está marcada. Márcala para mantenerla y aplicar los cambios. '
      + 'Para retirarla, márcala y vuelve a desmarcarla. Falta: disponibilidad, certificado.');
    assert.equal(w.status(2), 'Publicada.');
    assert.equal(cellOf(w.rows[2]!, 'finalUrl'), pageUrl(SALE));
    assert.equal(w.status(3), 'Conflicto: no sale en la web. Revisa: precio (solo el número, sin puntos ni símbolos).');
    assert.equal(w.status(4), 'Sin publicar. Falta: precio, Link Actempus.');
    assert.deepEqual(Object.fromEntries(w.summary!), {
      'Último resultado': 'Web actualizada. 13/12/26, 21:30', 'Espacio ocupado': '░░░░░░░░░░░░░░░░░░░░ 0 % (0 de 45 MB)',
      'Viviendas que aún caben': 'Unas 17', 'Viviendas en la web': '2', 'Con conflicto': '2 · filas 2, 4', Nuevas: '1',
      Retiradas: 'Ninguna', 'Publicadas sin fila en la hoja': 'Ninguna',
    });
  });
});

test('an unticked box at activation warns first and withdraws on the next run', async () => {
  await office([ibizaRow({ publish: false }), row()], async (w) => {
    await w.run();
    assert.deepEqual([w.pages(), w.withdrawals], [[SALE, IBIZA], []]);
    assert.match(String(w.status(1)), /Si la dejas sin marcar, se retirará en la próxima actualización\.$/);
    await w.run();
    assert.deepEqual(w.pages(), [SALE]);
  });
});

test('the same Sheet again writes no row, and the public record carries nothing private', async () => {
  await office([ibizaRow(), row()], async (w) => {
    await w.run();
    w.events.length = 0;
    await w.run();
    assert.deepEqual(w.events, ['build', 'upload', 'summary']);
    assert.doesNotMatch(JSON.stringify(w.record()), /Ficticia|example\.test|aaaaaa|bbbbbb/);
  });
});

test('the Sheet changes the data of Ibiza; a mistake later keeps the last good version', async () => {
  await office([ibizaRow({ price: 990000, availability: 'Reservado' })], async (w) => {
    await w.run();
    assert.equal(w.status(1), 'Publicada como reservada.');
    assert.equal(w.record().authoredFacts['ap-l8v3']!.price.amount, 990000);
    w.set(1, { price: '95O.000', area: 70 });
    await w.run();
    assert.equal(w.record().authoredFacts['ap-l8v3']!.price.amount, 990000);
    assert.equal(w.status(1), 'Conflicto: en la web sigue la versión anterior. Revisa: precio (solo el número, sin puntos ni símbolos).');
    w.set(1, { price: 950000 });
    await w.run();
    assert.equal(w.record().authoredFacts['ap-l8v3']!.price.amount, 950000);
  });
});

test('a published row in conflict keeps its page and photos byte for byte while the others move on', async () => {
  await office([ibizaRow(), row(), otherRow({ publish: false })], async (w) => {
    await w.run();
    const photos = () => [...w.site].filter(([path]) => path.includes('/media/ap-6316e0/')).map(([path, bytes]) => [path, Buffer.from(bytes).toString('base64')]);
    const cover = '/inmuebles/media/ap-6316e0/foto-a-large.webp';
    const { width, height } = await sharp(w.site.get(cover)!).metadata();
    w.site.set(cover, await sharp({ create: { width, height, channels: 3, background: 'red' } }).webp().toBuffer());
    const before = photos();
    assert.equal(before.length, 10);
    w.set(2, { price: 300000, certificate: '' });
    w.set(3, { publish: true });
    await w.run();
    assert.deepEqual(photos(), before);
    assert.equal(w.record().listings.find(({ publicId }) => publicId === 'ap-6316e0')!.price.amount, 250000);
    assert.deepEqual(w.pages(), [SALE, OTHER, IBIZA]);
    assert.deepEqual([w.status(2), w.status(3)], ['Conflicto: en la web sigue la versión anterior. Falta: certificado.', 'Publicada.']);
  });
});

test('unreadable photos are a conflict of that row only', async () => {
  await office([ibizaRow(), row(), otherRow({ photosFolder: 'c'.repeat(22) })], async (w) => {
    const { listImages } = w.options.source;
    w.options.source.listImages = async (folder) => (await listImages(folder)).map((file) => ({ ...file, id: folder[0]! + file.id }));
    w.options.source.download = async (id) => (id.startsWith('c') ? new Uint8Array([1, 2, 3]) : heic);
    await w.run();
    assert.deepEqual(w.pages(), [SALE, IBIZA]);
    assert.equal(w.status(3), 'Conflicto: no sale en la web. Falta: fotos que se puedan abrir (0 de 5).');
  });
});

test('unticking withdraws the page, photos included, Ibiza too; ticking again brings it back to the same address', async () => {
  await office([ibizaRow(), row()], async (w) => {
    await w.run();
    w.set(1, { publish: false });
    await w.run();
    assert.deepEqual([w.withdrawals, w.pages(), w.record().authored], [[IBIZA], [SALE], []]);
    assert.equal(w.status(1), 'Retirada de la web.');
    assert.equal(w.summary!.get('Retiradas'), '1 · fila 2');
    await w.run();
    assert.equal(w.status(1), 'Retirada de la web. Marca «Publicar en web» para que vuelva a salir.');
    w.set(1, { publish: true });
    w.set(2, { publish: false });
    await w.run();
    assert.deepEqual([w.pages(), w.status(1), w.status(2)], [[IBIZA], 'Publicada.', 'Retirada de la web.']);
    assert.ok(![...w.site.keys()].some((path) => path.includes('ap-6316e0')));
  });
});

test('the last listing cannot be withdrawn, and the row says what to do', async () => {
  await office([ibizaRow()], async (w) => {
    await w.run();
    w.set(1, { publish: false });
    await w.run();
    assert.deepEqual(w.pages(), [IBIZA]);
    assert.match(String(w.status(1)), /^Conflicto: es la única vivienda publicada/);
  });
});

test('deleting a row never unpublishes; the summary names the page without a row', async () => {
  await office([ibizaRow(), row()], async (w) => {
    await w.run();
    w.rows.splice(2, 1);
    await w.run();
    assert.deepEqual(w.pages(), [SALE, IBIZA]);
    assert.equal(w.summary!.get('Publicadas sin fila en la hoja'), pageUrl(SALE));
  });
});

test('sorting or editing the Sheet during the run only affects the rows touched', async () => {
  await office([ibizaRow(), row(), otherRow()], async (w) => {
    await w.run({
      upload: async (routes) => {
        await w.options.upload(routes);
        w.rows = [w.rows[0]!, w.rows[3]!, ['nueva'], w.rows[1]!, w.rows[2]!];
        w.set(4, { price: 300000 });
      },
    });
    assert.deepEqual([1, 2, 3, 4].map((n) => w.status(n)), ['Publicada.', undefined, 'Publicada.',
      'Pendiente: la fila cambió mientras se actualizaba la web. Vuelve a pedir la actualización.']);
    assert.equal(cellOf(w.rows[1]!, 'finalUrl'), pageUrl(OTHER));
    await w.run();
    assert.equal(w.status(4), 'Publicada.');
    assert.equal(w.record().listings.find(({ publicId }) => publicId === 'ap-6316e0')!.price.amount, 300000);
  });
});

test('a box changed while the site is being built stops before the upload', async () => {
  for (const change of [(w: World) => w.set(2, { publish: false }), (w: World) => { w.rows.splice(2, 1); }]) {
    await office([ibizaRow(), row()], async (w) => {
      await assert.rejects(w.run({ build: async () => { await w.options.build(); change(w); } }));
      assert.deepEqual(w.events, ['build', 'summary']);
      assert.match(w.summary!.get('Último resultado')!, /alguien cambió «Publicar en web».*sigue como estaba/);
    });
  }
});

test('new listings that do not fit wait; what is live keeps its place and the bar shows it', async () => {
  await office([ibizaRow(), row(), otherRow()], async (w) => {
    await w.run();
    const one = [...w.site].filter(([path]) => path.includes('/media/ap-6316e0/')).reduce((sum, [, bytes]) => sum + bytes.length, 0);
    w.set(2, { publish: false });
    await w.run();
    // Now only the third row is live: it stays, and the second one, above it in the Sheet, has no room left.
    w.set(2, { publish: true });
    await w.run({ limit: SITE_BYTES + Math.round(one * 1.5) });
    assert.deepEqual(w.pages(), [OTHER, IBIZA]);
    assert.deepEqual([w.status(2), w.status(3)],
      ['No cabe: la web está llena. Retira otra vivienda o consulta al responsable técnico.', 'Publicada.']);
    await w.run();
    assert.deepEqual([w.pages(), w.status(2)], [[SALE, OTHER, IBIZA], 'Publicada.']);
  });
});

test('over the real limit nothing is uploaded and the summary explains it', async () => {
  await office([ibizaRow()], async (w) => {
    await assert.rejects(w.run({ build: async () => { await w.options.build(); await writeFile(join(w.options.dist, 'big'), Buffer.alloc(45 * 1024 * 1024)); } }));
    assert.deepEqual(w.events, ['build', 'summary']);
    assert.match(w.summary!.get('Último resultado')!, /no cabe en el servidor. La web sigue como estaba/);
  });
});

test('technical failures leave the rows alone and say whether the site changed', async () => {
  const fail = async () => { throw new Error('offline'); };
  const cases: [(w: World) => Partial<OfficeOptions>, RegExp][] = [
    [(w) => ({ source: { ...w.options.source, listImages: fail } }), /problema técnico. La web sigue como estaba/],
    [(w) => ({ site: { ...w.options.site, catalogue: fail } }), /problema técnico. La web sigue como estaba/],
    [(w) => ({ site: { ...w.options.site, catalogue: async () => ({ version: 1, listings: [] }) } }), /La web sigue como estaba/],
    [() => ({ build: fail }), /La web sigue como estaba/],
    [(w) => ({ build: async () => { await w.options.build(); await rm(join(w.options.dist, 'inmuebles/publicadas.json')); } }), /La web sigue como estaba/],
    [() => ({ upload: fail }), /quedado a medias/],
    [() => ({ upload: async () => { throw new WithdrawalRefused(); } }), /la hoja no explica. La web sigue como estaba/],
    [(w) => ({ upload: async () => { w.rows[0] = w.rows[0]!.map((name) => (name === 'VALOR' ? 'PRECIO' : name)); } }), /revisa estas columnas.*VALOR/],
  ];
  for (const [patch, expected] of cases) {
    await office([ibizaRow(), row()], async (w) => {
      await assert.rejects(w.run(patch(w)));
      assert.match(w.summary!.get('Último resultado')!, expected);
      assert.deepEqual([w.status(1), w.status(2)], ['', '']);
    });
  }
});

test('answers lost after a good upload are completed by the next run', async () => {
  await office([ibizaRow(), row()], async (w) => {
    const { batchUpdate } = w.options.source;
    let failures = 1;
    w.options.source.batchUpdate = async (data) => (data[0]!.range.startsWith("'Hoja 1'") && failures-- > 0 ? Promise.reject(new Error('timeout')) : batchUpdate(data));
    await assert.rejects(w.run());
    assert.match(w.summary!.get('Último resultado')!, /La web se actualizó, pero faltan respuestas/);
    assert.deepEqual(w.pages(), [SALE, IBIZA]);
    await w.run();
    assert.deepEqual([w.status(2), cellOf(w.rows[2]!, 'finalUrl')], ['Publicada.', pageUrl(SALE)]);
  });
});

test('a page left by an interrupted upload does not block later runs, with or without its row', async () => {
  for (const left of [[row({ certificate: '' })], []]) {
    await office([ibizaRow()], async (w) => {
      await w.run();
      w.rows.push(...left);
      w.site.set(`/inmuebles/${SALE}/index.html`, Buffer.from('unfinished'));
      await w.run();
      assert.deepEqual(w.pages(), [IBIZA]);
    });
  }
});

test('a photo lost or cut short on the server leaves that page with the rest and does not stop the others', async () => {
  for (const damage of [
    (w: World, path: string) => w.site.delete(path),
    (w: World, path: string) => w.site.set(path, w.site.get(path)!.slice(0, -20)),
    (w: World, path: string) => w.site.set(path, Buffer.from('<html>')),
  ]) {
    await office([ibizaRow(), row(), otherRow()], async (w) => {
      const { listImages } = w.options.source;
      w.options.source.listImages = async (folder) => [...await listImages(folder), { id: '6', name: 'z.heic', mimeType: 'image/heic' }];
      await w.run();
      damage(w, '/inmuebles/media/ap-6316e0/foto-a-large.webp');
      w.set(2, { certificate: '' });
      w.set(3, { price: 777000 });
      await w.run();
      const [held] = w.record().listings.filter(({ publicId }) => publicId === 'ap-6316e0') as any[];
      assert.deepEqual([held.media.gallery.length, held.media.hero.id], [5, 'foto-b']);
      assert.equal(w.record().listings.find(({ publicId }) => publicId === 'ap-c812e1')!.price.amount, 777000);
      damage(w, '/inmuebles/media/ap-6316e0/foto-b-compact.webp');
      await assert.rejects(w.run());
      assert.deepEqual(w.pages(), [SALE, OTHER, IBIZA], 'too few photos left: nothing is removed');
    });
  }
});

test('if the record of what is live is lost, no page is withdrawn', async () => {
  await office([ibizaRow(), row()], async (w) => {
    await w.run();
    w.site.delete('/inmuebles/publicadas.json');
    w.set(2, { publish: false });
    await assert.rejects(w.run(), WithdrawalRefused);
    assert.deepEqual([w.pages(), w.withdrawals], [[SALE, IBIZA], []]);
    w.set(2, { publish: true });
    await w.run();
    assert.equal(w.status(2), 'Publicada.');
  });
});

test('a dry run builds but never uploads or writes; without the control tab the rows are still answered', async () => {
  await office([ibizaRow()], async (w) => {
    await w.run({ apply: false });
    await assert.rejects(w.run({ apply: false, build: async () => { throw new Error('x'); } }));
    assert.deepEqual(w.events, ['build']);
    w.summary = null;
    await w.run();
    assert.equal(w.status(1), 'Publicada.');
  });
});

test('the uploader keeps its public diagnostics and distinguishes a refused withdrawal', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'office-upload-'));
  try {
    await writeFile(join(dir, 'python'), '#!/bin/sh\necho "report $*"\necho "secret:$GOOGLE_SERVICE_ACCOUNT_JSON"\nexit $IONOS_SFTP_TEST_EXIT\n');
    await chmod(join(dir, 'python'), 0o755);
    const script = 'import { uploadOfficeSite, WithdrawalRefused } from "./scripts/sheet-status/office-publish";'
      + 'try { uploadOfficeSite(["gone-ap-456789"]); console.log("done"); }'
      + 'catch (e) { console.log(e instanceof WithdrawalRefused ? "refused" : "failed"); }';
    for (const [exit, outcome] of [['0', 'done'], ['3', 'refused'], ['1', 'failed']]) {
      const child = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', env: {
        PATH: dir + ':' + process.env.PATH, GOOGLE_SERVICE_ACCOUNT_JSON: 'private', IONOS_SFTP_TEST_EXIT: exit,
      } });
      assert.equal(child.stdout, 'report scripts/ap-ops/simple_upload.py --source dist --apply --office --withdraw gone-ap-456789\n'
        + 'secret:\n' + outcome + '\n');
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});

// Opt in only in an empty scratch copy: Astro reads the generated catalogue relative to cwd.
if (process.env.AP_OFFLINE_BUILD === '1') {
  test('real offline builds: publish, then withdraw Ibiza and keep the other page from the site itself', { timeout: 240000 }, async () => {
    const { existsSync } = await import('node:fs');
    assert.ok(!existsSync('dist') && !existsSync('.generated'), 'use a clean scratch copy');
    await office([ibizaRow({ price: 990000, rooms: 3 }), row({ availability: 'Reservado' })], async (w) => {
      Object.assign(w.options, {
        outFile: '.generated/sheet-listings.json', media: join(process.cwd(), '.generated/sheet-media'),
        build: async () => buildOfficeSite(w.options.media, (phase) => console.log(phase)),
      });
      const real = { ...w.options, dist: 'dist' };
      const upload = async (routes: string[]) => {
        await rm(join(w.dir, 'dist'), { recursive: true, force: true });
        await cp('dist', join(w.dir, 'dist'), { recursive: true });
        await w.options.upload(routes);
      };
      await runOffice({ ...real, upload });
      const page = (route: string) => text(w.site.get(`/inmuebles/${route}/index.html`)!);
      assert.match(page(IBIZA), /990\.000[^]*tres dormitorios y un baño/);
      assert.doesNotMatch(page(IBIZA), /1\.049\.000|[Dd]os dormitorios/);
      for (const route of [IBIZA, SALE]) {
        assert.ok(text(w.site.get('/sitemap-0.xml')!).includes(pageUrl(route)));
        assert.doesNotMatch(page(route), /Ficticia|example\.test|drive\.google/);
      }
      const photos = [...w.site.keys()].filter((path) => path.includes('/media/ap-6316e0/'));
      assert.equal(photos.length, 10);
      const base = [...w.site].filter(([path]) => !photos.includes(path)).reduce((sum, [, bytes]) => sum + bytes.length, 0);
      assert.ok(base < SITE_BYTES, `the site without Sheet photos takes ${base} bytes`);

      w.set(1, { publish: false });
      w.set(2, { certificate: '' });
      await runOffice({ ...real, upload });
      assert.deepEqual(w.pages(), [SALE]);
      assert.ok(![...w.site].some(([path, bytes]) => path.includes('l8v3') || (path.endsWith('.html') && text(bytes).includes('ap-l8v3'))));
      assert.match(page(SALE), /Reservad/);
      assert.equal(w.status(2), 'Conflicto: en la web sigue la versión anterior. Falta: certificado.');
    });
  });
}
