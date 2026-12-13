import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ibizaListing } from '../../src/data/listings/ibiza-ap-k7r2';
import { ibizaRetiroListing } from '../../src/data/listings/ibiza-retiro-ap-l8v3';
import { IBIZA, LINKS, OTHER, SALE, header, ibizaRow, row } from './office-fixtures';
import { decide, pageUrl, planRows, type AuthoredInfo, type DriveLookup, type Outcome } from './plan';
import { buildHeaderMap } from './rules';

const map = buildHeaderMap(header);
const authored = new Map<string, AuthoredInfo>([
  ['ap-l8v3', { listing: ibizaRetiroListing, ready: true }],
  ['ap-k7r2', { listing: ibizaListing, ready: false }],
]);
const LIVE = new Map([['ap-l8v3', IBIZA], ['ap-6316e0', SALE]]);

function fakeDrive() {
  const calls: string[] = [];
  const drive: DriveLookup = {
    async fileAccess(_id, expect) { calls.push(expect); return 'ok'; },
    async countImages() { calls.push('count'); return 6; },
  };
  return { drive, calls };
}
const plan = (rows: unknown[][], live = new Map<string, string>()) => planRows([header, ...rows], map, fakeDrive().drive, authored, live);
const codes = async (rows: unknown[][], live?: Map<string, string>) => (await plan(rows, live)).map(({ missing }) => missing.map(({ code }) => code));

test('every combination of box, data and live page has one outcome, decided by that row alone', async () => {
  const table: [unknown, boolean, boolean, Outcome][] = [
    [true, true, true, 'publish'], [true, true, false, 'publish'],
    [true, false, true, 'held'], [true, false, false, 'conflict'],
    [false, true, true, 'withdraw'], [false, false, true, 'withdraw'],
    [false, true, false, 'idle'], [false, false, false, 'idle'],
    ['', true, true, 'held'], ['', true, false, 'idle'],
    ['si', true, true, 'held'], [undefined, false, true, 'held'],
  ];
  for (const [publish, complete, isLive, expected] of table) {
    const live = new Map([['ap-l8v3', IBIZA], ...(isLive ? [['ap-6316e0', SALE] as const] : [])]);
    const plans = await plan([ibizaRow(), row({ publish, ...(complete ? {} : { price: '' }) })], live);
    const { outcomes, held } = decide(plans, live, false);
    assert.deepEqual([...outcomes.values()], ['publish', expected], JSON.stringify([publish, complete, isLive]));
    assert.deepEqual(held, expected === 'held' ? ['ap-6316e0'] : []);
  }
});

test('a live listing without a row stays, whatever happened to the row', async () => {
  const decision = decide(await plan([ibizaRow()], LIVE), LIVE, false);
  assert.deepEqual([decision.held, decision.orphans, decision.withdrawals], [['ap-6316e0'], ['ap-6316e0'], []]);
});

test('two rows for the same listing hold it; neither can change or remove it', async () => {
  const plans = await plan([ibizaRow(), row(), row({ publish: false })], LIVE);
  assert.match(plans[1]!.missing[0]!.label, /repetido en la fila 4/);
  const decision = decide(plans, LIVE, false);
  assert.deepEqual([...decision.outcomes.values()], ['publish', 'held', 'held']);
  assert.deepEqual([decision.held, decision.orphans, decision.withdrawals], [['ap-6316e0'], [], []]);
});

test('the first run never withdraws, and the site is never left without listings', async () => {
  const unticked = await plan([ibizaRow({ publish: false })], LIVE);
  const first = decide(unticked, new Map([['ap-l8v3', IBIZA]]), true);
  assert.deepEqual([[...first.outcomes.values()], first.held, first.withdrawals, first.keepsLast], [['held'], ['ap-l8v3'], [], false]);
  const last = decide(unticked, new Map([['ap-l8v3', IBIZA]]), false);
  assert.deepEqual([[...last.outcomes.values()], last.held, last.withdrawals, last.keepsLast], [['held'], ['ap-l8v3'], [], true]);
  const both = decide(await plan([ibizaRow({ publish: false }), row()], LIVE), LIVE, false);
  assert.deepEqual([[...both.outcomes.values()], both.withdrawals], [['withdraw', 'publish'], [IBIZA]]);
});

test('pages left behind by an interrupted run may be removed once the site records what it publishes', async () => {
  const live = new Map([['ap-l8v3', IBIZA]]);
  const plans = await plan([ibizaRow(), row({ price: '' }), row({ link: LINKS[0], publish: false, finalUrl: pageUrl(OTHER) })], live);
  assert.deepEqual(decide(plans, live, false).withdrawals, [SALE, OTHER]);
  assert.deepEqual(decide(plans, live, true).withdrawals, [OTHER], 'without that record only an explicit request counts');
});

test('an authored listing keeps its photos and its verified energy, not its certificate', async () => {
  const { drive, calls } = fakeDrive();
  const plans = await planRows([header, ibizaRow(), row()], map, drive, authored);
  assert.deepEqual(plans.map(({ missing }) => missing), [[], []]);
  assert.deepEqual(calls, ['file', 'file', 'folder', 'count']);
  assert.deepEqual(await codes([ibizaRow({ certificate: '' })]), [['certificate']]);
  assert.deepEqual(await codes([ibizaRow({ energyRating: 'D' })]), [['energy_consumption', 'energy_emissions']]);
});

test('URL FINAL belongs to its own row', async () => {
  for (const finalUrl of ['', pageUrl(SALE), pageUrl(SALE).slice(0, -1), pageUrl(SALE).replace('https://', 'https://www.')]) {
    assert.deepEqual(await codes([row({ finalUrl })]), [[]], finalUrl);
  }
  for (const finalUrl of ['https://example.test/otra', pageUrl('ibiza-retiro-madrid-ap-zzzzzz'), pageUrl('otra-ruta-ap-6316e0')]) {
    assert.deepEqual(await codes([row({ finalUrl })], LIVE), [['final_url']], finalUrl);
  }
  // Copying the row of a live listing to start a new one is the likely mistake.
  assert.deepEqual(await codes([ibizaRow(), row({ finalUrl: pageUrl(IBIZA) })]), [['duplicate_id'], ['duplicate_id']]);
});

test('a live route survives a change of neighbourhood', async () => {
  const [moved] = await plan([row({ neighborhood: 'Salamanca', finalUrl: pageUrl(SALE) })], LIVE);
  assert.deepEqual([moved!.identity!.routeKey, moved!.missing], [SALE, []]);
});

test('an authored page that is not approved is a conflict of its own row', async () => {
  const finalUrl = pageUrl(ibizaListing.routeKey);
  const plans = await plan([row({ finalUrl })]);
  assert.deepEqual(plans[0]!.missing.map(({ code }) => code), ['authored']);
  assert.equal(decide(plans, new Map(), false).outcomes.get(plans[0]!), 'conflict');
});

test('a row without Link Actempus gets an answer; an empty one does not', async () => {
  const plans = await plan([row({ link: '', publish: '' }), [], row({ link: '', address: '', publish: false })]);
  assert.deepEqual(plans.map(({ row: n, missing }) => [n, missing.map(({ label }) => label)]), [[2, ['Link Actempus']]]);
});
