import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LIMIT_BYTES, checkSize, report } from './size-guard';

async function withTree(run: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'size-guard-test-'));
  try {
    await mkdir(join(dir, 'inmuebles', 'media'), { recursive: true });
    await mkdir(join(dir, '_astro'));
    await writeFile(join(dir, 'index.html'), Buffer.alloc(100));
    await writeFile(join(dir, 'inmuebles', 'media', 'a.webp'), Buffer.alloc(3000));
    await writeFile(join(dir, 'inmuebles', 'page.html'), Buffer.alloc(500));
    await writeFile(join(dir, '_astro', 'app.js'), Buffer.alloc(1000));
    await symlink('/etc', join(dir, 'link'));
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('the limit is 45 MiB', () => {
  assert.equal(LIMIT_BYTES, 47185920);
});

test('sums regular files, ignores symlinks, and ranks top-level entries', async () => {
  await withTree(async (dir) => {
    const result = await checkSize(dir, 4600);
    assert.equal(result.total, 4600);
    assert.equal(result.ok, true);
    assert.deepEqual(result.top, [
      { name: 'inmuebles', bytes: 3500 },
      { name: '_astro', bytes: 1000 },
      { name: 'index.html', bytes: 100 },
    ]);
    assert.equal((await checkSize(dir, 4599)).ok, false);
  });
});

test('the report says clearly when the build is too big', async () => {
  await withTree(async (dir) => {
    const over = report(await checkSize(dir, 4599)).join('\n');
    assert.match(over, /FAIL/);
    assert.match(over, /inmuebles/);
    assert.match(report(await checkSize(dir, 4600)).join('\n'), /OK/);
  });
});

test('CLI: exit 0 under the limit, exit 1 for a missing folder', async () => {
  await withTree(async (dir) => {
    const ok = spawnSync('bun', [join(import.meta.dirname, 'size-guard.ts'), dir], { encoding: 'utf8' });
    assert.equal(ok.status, 0);
    assert.match(ok.stdout, /OK/);
    const missing = spawnSync('bun', [join(import.meta.dirname, 'size-guard.ts'), join(dir, 'nope')], { encoding: 'utf8' });
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /not a folder/);
  });
});
