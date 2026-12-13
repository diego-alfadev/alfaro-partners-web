import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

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
