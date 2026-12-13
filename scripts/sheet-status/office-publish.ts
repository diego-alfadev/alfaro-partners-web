import { spawnSync } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { authoredListingEntries } from '../../src/data/listings';
import { SHEET_LISTINGS_FILE } from '../../src/lib/generated-intake';
import { approvedListings } from '../approved-listings';
import { checkSize } from '../size-guard';
import { Google, getAccessToken, loadConfig } from './google';
import { applyReturn, assertUnchanged, hasOwnUrl, prepareReturn, type OfficeReturn } from './office-return';
import { authoredIndex, type CatalogueDiff } from './plan';
import { publishBuild, type BuildSource } from './publish-build';
import { buildHeaderMap } from './rules';

const site = 'https://alfaropartners.es';
const authored = authoredIndex(authoredListingEntries);
const targets = (diff: CatalogueDiff) => [...diff.publish, ...diff.keep];

/** The server still holds a listing that this run would remove without permission. Nothing was uploaded. */
export class WithdrawalRefused extends Error {}

export interface OfficeOptions {
  source: BuildSource & Pick<Google, 'batchUpdate'>;
  apply: boolean;
  allowWithdrawals: boolean;
  media: string;
  outFile: string;
  dist: string;
  build(): Promise<void>;
  upload(withdrawals: string[]): Promise<void>;
}

function preservesCatalogue(diff: CatalogueDiff) {
  // A missing or no-longer-ready authored entry must not disappear from the baseline itself.
  return approvedListings.length > 0 && approvedListings.every(id =>
    diff.keep.some(p => p.authored === 'ready' && p.identity?.publicId === id
      && p.identity.routeKey === authored.get(id)?.listing.routeKey))
    && !diff.withdraw.length && targets(diff).every(hasOwnUrl);
}

async function assertBuilt(dist: string, diff: CatalogueDiff) {
  const routes = ['inmuebles', ...targets(diff).map(p => 'inmuebles/' + p.identity!.routeKey)];
  for (const route of routes) {
    const file = await stat(join(dist, route, 'index.html'));
    if (!file.isFile() || !file.size) throw new Error('Missing built page');
  }
}

/** No raw inventory or plan crosses a job boundary. A dry run cannot call either writer. */
export async function runOffice(o: OfficeOptions) {
  let prepared: OfficeReturn | undefined;
  const withdrawals: string[] = [];
  const { diff } = await publishBuild({
    source: o.source, media: o.media, outFile: o.outFile, authored, approved: approvedListings,
    log: () => {}, // The interactive diff includes row-level data. Never relay it to Actions.
    async beforeWrite(rows, plans, diff) {
      prepared = prepareReturn(rows, plans, diff);
      if (!preservesCatalogue(diff)) {
        if (o.apply) await applyReturn(o.source, prepared, 'blocked');
        throw new Error('Publication blocked: reconcile the protected listing and fixed routes.');
      }
      if (!o.allowWithdrawals) return;
      const map = buildHeaderMap(rows[0]!);
      for (const p of plans) {
        const route = p.identity?.routeKey;
        if (p.authored !== 'none' || !route || !/-ap-[a-z0-9]{6}$/.test(route)) continue;
        if (rows[p.row - 1]?.[map.publish] !== false || p.missing.some(m => m.code === 'duplicate_id')) continue;
        if (p.fields.finalUrl === site + '/inmuebles/' + route + '/') withdrawals.push(route);
      }
    },
  });
  if (!prepared) throw new Error('Missing publication plan');
  await o.build();
  await assertBuilt(o.dist, diff);
  if (!(await checkSize(o.dist)).ok) {
    if (o.apply) await applyReturn(o.source, prepared, 'capacity');
    throw new Error('Publication stopped: capacity exceeded');
  }
  if (!o.apply) return;
  await assertUnchanged(o.source, prepared);
  try {
    await o.upload(withdrawals);
  } catch (error) {
    if (error instanceof WithdrawalRefused) await applyReturn(o.source, prepared, 'blocked');
    throw error;
  }
  await applyReturn(o.source, prepared, 'published');
}

// Forward only the settings used by the child. Their output is public: the catalogue holds no private inputs.
function run(command: string, args: string[], env: NodeJS.ProcessEnv) {
  const { PATH, HOME, TMPDIR, LANG, OPENSSL_CONF } = process.env;
  const result = spawnSync(command, args, { stdio: 'inherit', env: { PATH, HOME, TMPDIR, LANG, OPENSSL_CONF, ...env } });
  return result.error ? null : result.status;
}

function must(status: number | null) {
  if (status !== 0) throw new Error('Child step failed');
}

export function buildOfficeSite(media: string, stage: (name: string) => void) {
  const env = {
    AP_SHEET_MEDIA_DIR: media, ASTRO_TELEMETRY_DISABLED: '1', PUBLIC_SITE_URL: site,
    PUBLIC_BASE_PATH: '/', PUBLIC_GTAG_ID: process.env.PUBLIC_GTAG_ID,
  };
  stage('listing validation');
  must(run('bun', ['run', 'validate:listings'], env));
  stage('static build');
  must(run('bun', ['run', 'build:ionos'], env));
}

/** The uploader's own report is written for public logs, so a failed transfer stays diagnosable. */
export function uploadOfficeSite(withdrawals: string[]) {
  const sftp = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.startsWith('IONOS_SFTP_')));
  const status = run('python', ['scripts/ap-ops/simple_upload.py', '--source', 'dist', '--apply', '--office',
    ...withdrawals.flatMap(route => ['--withdraw', route])], { ...sftp, PYTHONDONTWRITEBYTECODE: '1' });
  if (status === 3) throw new WithdrawalRefused('Publication blocked: the server would lose a listing.');
  must(status);
}

async function main(args: string[]) {
  const apply = args.length === 1 && args[0] === '--apply';
  if (args.length && !apply) throw new Error('Usage: bun run office-publish [--apply]');
  if (process.env.PROPERTY_DRAFT_PREVIEW === '1') throw new Error('No draft builds');
  if (apply && (process.env.AP_OFFICE_ENABLED !== 'true' || process.env.GITHUB_REF !== 'refs/heads/main'
    || process.env.GITHUB_ACTIONS !== 'true')) {
    console.error('Office activation required on Actions main.');
    process.exitCode = 1;
    return;
  }
  const config = loadConfig(process.env);
  const source = new Google(await getAccessToken(config.account), config.sheetId);
  const media = join(process.cwd(), '.generated', 'sheet-media');
  let phase = 'inventory and cutover checks';
  try {
    await runOffice({
      source, apply, media, dist: 'dist', outFile: SHEET_LISTINGS_FILE,
      allowWithdrawals: process.env.AP_OFFICE_ALLOW_WITHDRAWALS === 'true',
      async build() {
        buildOfficeSite(media, name => { phase = name; });
        phase = 'page, capacity and inventory checks';
      },
      async upload(routes) {
        phase = 'upload or public verification; inspect the site before retrying';
        uploadOfficeSite(routes);
        phase = 'site uploaded; Sheet confirmation incomplete, inspect before retrying';
      },
    });
    console.log(apply ? 'Site verified and office statuses reconciled.' : 'Build checks passed. No upload or writeback.');
  } catch (error) {
    if (error instanceof WithdrawalRefused) phase = 'the withdrawal check; nothing was uploaded';
    console.error('Office workflow stopped during ' + phase + '.');
    process.exitCode = 1;
  }
}

if (import.meta.main) {
  main(process.argv.slice(2)).catch(() => {
    console.error('Office configuration or authorization failed. Usage: bun run office-publish [--apply]');
    process.exitCode = 1;
  });
}
