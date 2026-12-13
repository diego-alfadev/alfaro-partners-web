import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HEADERS, type HeaderKey } from './rules';
import { buildOfficeSite, runOffice, WithdrawalRefused, type OfficeOptions } from './office-publish';

const existing = 'ibiza-retiro-madrid-ap-l8v3';
const url = (key: string) => 'https://alfaropartners.es/inmuebles/' + key + '/';
const header = Object.values(HEADERS);
function row(patch: Partial<Record<HeaderKey, unknown>> = {}) {
  const values: Record<HeaderKey, unknown> = {
    address: 'Ficticia 33', neighborhood: 'Ibiza', price: 250000, area: 85, rooms: 2, bathrooms: 1,
    link: 'https://example.test/0f8fad5b-d9cb-469f-a165-70867728950e', publish: true, availability: 'Disponible',
    energyRating: 'C', energyConsumption: 100, energyEmissions: 15, certificate: 'a'.repeat(22),
    photosFolder: 'b'.repeat(22), status: '', finalUrl: url(existing), ...patch,
  };
  return (Object.keys(HEADERS) as HeaderKey[]).map(k => values[k]);
}

async function setup(body: (o: OfficeOptions, state: {
  rows: unknown[][]; events: string[]; updates: string[]; dir: string;
}) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'office-case-'));
  const state = { rows: [header, row()], events: [] as string[], updates: [] as string[], dir };
  const dist = join(dir, 'dist');
  const o: OfficeOptions = {
    apply: true, allowWithdrawals: false, media: join(dir, 'photos'), outFile: join(dir, 'input.json'), dist,
    source: {
      async batchGet() { return [structuredClone(state.rows)]; },
      async batchUpdate(data) {
        state.events.push('write');
        state.updates.push(...data.map(cell => cell.values[0]![0]!));
        return data.length;
      },
      async fileAccess() { return 'ok'; },
      async countImages() { return 5; },
      async listImages() { return []; },
      async download() { throw new Error('No network'); },
    },
    async build() {
      state.events.push('build');
      const path = join(dist, 'inmuebles', existing);
      await mkdir(path, { recursive: true });
      await writeFile(join(path, 'index.html'), 'test');
      await writeFile(join(dist, 'inmuebles/index.html'), 'catalogue');
    },
    async upload(withdrawals) { state.events.push('upload:' + withdrawals.join(',')); },
  };
  try { await body(o, state); } finally { await rm(dir, { recursive: true, force: true }); }
}

function addGenerated(o: OfficeOptions, rows: unknown[][]) {
  rows.push(row({ finalUrl: '', link: 'https://example.test/7c9e6679-7425-40de-944b-e07fc1f90ae7' }));
  o.source.listImages = async () => Array.from({length: 5}, (_, i) =>
    ({id: String(i), name: 'Ficticia' + i + '.heic', mimeType:'image/heic'}));
  o.source.download = () => readFile(join(import.meta.dirname, 'fixtures/synthetic-400x300-orientation6.heic'));
}

test('office refuses missing, unchecked, incomplete or moved protected row before replacing the catalogue', async () => {
  for (const replacement of [null, row({ publish: false }), row({ availability: '' }), row({ certificate: '' }),
    row({ finalUrl: url('not-the-live-route-ap-l8v3') })]) {
    await setup(async (o, s) => {
      if (replacement) s.rows[1] = replacement; else s.rows.pop();
      await writeFile(o.outFile, 'previous');
      await assert.rejects(runOffice(o), /blocked/);
      assert.equal(await readFile(o.outFile, 'utf8'), 'previous');
      assert.deepEqual(s.events, replacement ? ['write'] : []);
      assert.ok(s.updates.every(v => v.startsWith('No se actualizó')));
    });
  }
});

test('dry run builds but never deploys or writes, including a failed cutover', async () => {
  await setup(async (o, s) => {
    o.apply = false;
    await runOffice(o);
    s.rows[1] = row({ publish: false, availability: '', certificate: '' });
    await assert.rejects(runOffice(o), /blocked/);
    assert.deepEqual(s.events, ['build']);
  });
});

test('full run with HEIC fixtures: verify pages, upload then confirm and return stable URL', async () => {
  await setup(async (o, s) => {
    addGenerated(o, s.rows);
    const build = o.build;
    o.build = async () => {
      await build();
      const generated = JSON.parse(await readFile(o.outFile, 'utf8'));
      assert.ok(!JSON.stringify(generated).includes('Ficticia'));
      const path = join(o.dist, 'inmuebles', generated.listings[0].routeKey);
      await mkdir(path);
      await writeFile(join(path, 'index.html'), 'new page');
    };
    await runOffice(o);
    assert.deepEqual(s.events, ['build', 'upload:', 'write']);
    assert.ok(s.updates.includes(url('ibiza-retiro-madrid-ap-6316e0')));
    assert.equal(s.updates.filter(v => v === 'Publicada en la web.').length, 2);
    assert.equal((await readdir(join(o.media,'ap-6316e0'))).length, 10);
  });
});

test('failed upload or changed checkbox never confirms publication', async () => {
  for (const failure of ['upload', 'pre', 'post', 'missing-page']) {
    await setup(async (o, s) => {
      const build = o.build;
      o.build = async () => {
        await build();
        if (failure === 'pre') s.rows[1] = row({publish:false});
        if (failure === 'missing-page') await rm(join(o.dist, 'inmuebles', existing, 'index.html'));
      };
      o.upload = async () => {
        s.events.push('upload');
        if (failure === 'upload') throw new Error('verification failed');
        if (failure === 'post') s.rows[1] = row({publish:false});
      };
      await assert.rejects(runOffice(o));
      assert.deepEqual(s.events, ['pre','missing-page'].includes(failure) ? ['build'] : ['build','upload']);
    });
  }
});

test('size stop reports capacity but no URL or upload', async () => {
  await setup(async (o, s) => {
    const build = o.build;
    o.build = async () => { await build(); await writeFile(join(o.dist,'big'), Buffer.alloc(45 * 1024 * 1024)); };
    await assert.rejects(runOffice(o), /capacity/);
    assert.deepEqual(s.events, ['build', 'write']);
    assert.match(s.updates[0]!, /45 MiB/);
  });
});

test('withdrawal after cutover needs an explicit false checkbox, valid unique fixed URL and opt-in', async () => {
  for (const [allow, value, expected] of [[false,false,''],[true,'',''],[true,false,'ibiza-retiro-madrid-ap-6316e0']] as const) {
    await setup(async (o,s) => {
      o.allowWithdrawals = allow;
      s.rows.push(row({ finalUrl: url('ibiza-retiro-madrid-ap-6316e0'), publish: value,
        link: 'https://example.test/7c9e6679-7425-40de-944b-e07fc1f90ae7' }));
      await runOffice(o);
      assert.equal(s.events[1], 'upload:' + expected);
    });
  }
});

test('a withdrawal refused by the server is explained in the Sheet; other upload failures stay silent', async () => {
  for (const [error, events] of [[new WithdrawalRefused(), ['build', 'write']], [new Error('offline'), ['build']]] as const) {
    await setup(async (o, s) => {
      s.rows[1] = row({ status: 'Publicada en la web.' });
      s.rows.push(row({ finalUrl: url('ibiza-retiro-madrid-ap-6316e0'), publish: false, status: 'Publicada en la web.',
        link: 'https://example.test/7c9e6679-7425-40de-944b-e07fc1f90ae7' }));
      o.upload = async () => { throw error; };
      await assert.rejects(runOffice(o), e => e === error);
      assert.deepEqual(s.events, events);
      assert.deepEqual(s.updates, events.length === 1 ? [] : [
        'No se actualizó la web: revisa las fichas que se retirarían.',
        'No se actualizó la web: revisa las fichas que se retirarían. «Publicar en web» está desmarcada.',
      ]);
    });
  }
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

test('a foreign URL FINAL blocks the run and names the row that has to be fixed', async () => {
  await setup(async (o, s) => {
    addGenerated(o, s.rows);
    s.rows[2] = row({ finalUrl: 'https://example.test/otra', link: 'https://example.test/7c9e6679-7425-40de-944b-e07fc1f90ae7' });
    await assert.rejects(runOffice(o), /blocked/);
    assert.deepEqual(s.updates, [
      'No se actualizó la web: revisa las fichas que se retirarían.',
      'No se actualizó la web: revisa las fichas que se retirarían. Revisa «URL FINAL»: déjala vacía o con su dirección original.',
    ]);
  });
});

// Opt in only in an empty scratch copy: Astro reads the generated catalogue relative to cwd.
if (process.env.AP_OFFLINE_BUILD === '1') {
  test('real offline office build contains both pages without private inputs', { timeout: 120000 }, async () => {
    await setup(async (o, s) => {
      addGenerated(o, s.rows);
      const { existsSync } = await import('node:fs');
      assert.ok(!existsSync('dist') && !existsSync('.generated'), 'use a clean scratch copy');
      o.apply = false;
      o.outFile = '.generated/sheet-listings.json';
      o.dist = 'dist';
      o.build = async () => buildOfficeSite(o.media, phase => console.log(phase));
      await runOffice(o);
      const key = 'ibiza-retiro-madrid-ap-6316e0';
      const map = await readFile('dist/sitemap-0.xml', 'utf8');
      for (const route of [key, existing]) {
        assert.ok(map.includes(url(route)));
        const html = await readFile(join('dist/inmuebles', route, 'index.html'), 'utf8');
        assert.doesNotMatch(html, /Ficticia|example\.test|drive\.google|Tipo de superficie por verificar/);
      }
      assert.equal((await readdir('dist/inmuebles/media/ap-6316e0')).length, 10);
      assert.ok(!map.includes('ap-k7r2'));
      assert.deepEqual(s.events, []);
    });
  });
}
