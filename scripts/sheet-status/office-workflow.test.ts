import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { unexplained } from './summary';

test('main and office requests use one gated pipeline with no legacy uploader fallback', () => {
  const workflow = readFileSync('.github/workflows/deploy-ionos.yml', 'utf8');
  assert.match(workflow, /push:\s+branches:\s+- main/);
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /github.ref == 'refs\/heads\/main'/);
  assert.match(workflow, /github.event_name == 'push' \|\| inputs.deploy == 'true'/);
  assert.match(workflow, /vars.AP_OFFICE_ENABLED/);
  assert.match(workflow, /bun run office-publish --apply/);
  assert.doesNotMatch(workflow, /simple_upload\.py|alfaro-partners-dist/);
  assert.match(workflow, /if: github\.event_name == 'push'\n\s+run: bun audit/);
  const status = readFileSync('.github/workflows/sheet-status.yml','utf8');
  assert.match(status, /vars.AP_OFFICE_ENABLED/);
  // GitHub keeps one pending run per group: a status check must never displace a queued publication.
  assert.match(status, /group: sheet-status/);
});

test('a run that dies outside the publication step still reaches the Sheet, without any installed package', async () => {
  const workflow = readFileSync('.github/workflows/deploy-ionos.yml', 'utf8');
  const notice = workflow.slice(workflow.indexOf('\n  notice:'));
  assert.match(notice, /always\(\)/);
  assert.match(notice, /needs\.office\.outputs\.publication != 'failure'/);
  assert.match(workflow, /id: publication/);
  assert.doesNotMatch(notice, /bun install/);

  const dir = await mkdtemp(join(tmpdir(), 'office-notice-'));
  try {
    for (const file of ['summary.ts', 'google.ts']) await cp(`scripts/sheet-status/${file}`, join(dir, file));
    const run = spawnSync('bun', ['--no-install', join(dir, 'summary.ts'), 'skipped'], { cwd: dir, env: { PATH: process.env.PATH }, encoding: 'utf8' });
    assert.deepEqual([run.status, run.stdout], [1, '']);
    assert.match(run.stderr, /^The failure notice could not be written to the Sheet\.\s*$/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  assert.match(unexplained('skipped'), /La web sigue como estaba/);
  assert.match(unexplained(''), /La web sigue como estaba/);
  assert.match(unexplained('cancelled'), /puede haber quedado a medias/);
});

test('apply requires explicit activation on Actions main before connecting; the status check rejects unknown options', () => {
  for (const [script, arg, pattern] of [
    ['office-publish.ts','--apply', /activation/i],
    ['run.ts','--apply', /Usage:.*--write/],
  ] as const) {
    const run = spawnSync('bun', ['scripts/sheet-status/' + script, arg], {
      env: { PATH: process.env.PATH, GITHUB_REF: 'refs/heads/main', GITHUB_ACTIONS: 'true' }, encoding: 'utf8',
    });
    assert.equal(run.status, 1);
    assert.equal(run.stdout, '');
    assert.match(run.stderr, pattern);
  }
});

test('without an office handoff the original validator reports remain usable', () => {
  if (existsSync('.generated/sheet-listings.json')) return;
  const check = spawnSync('bun', ['run', 'validate:listings'], { encoding: 'utf8' });
  assert.equal(check.status, 0);
  assert.match(check.stdout, /Registry validated ap-l8v3: 13 images, independent draft\./);
  assert.match(check.stdout, /guided tour block for every listing/);
  assert.match(check.stdout, /Both independent property SEO identities/);
});
