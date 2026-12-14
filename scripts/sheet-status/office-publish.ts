import { spawnSync } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { authoredListingEntries } from '../../src/data/listings';
import { SHEET_LISTINGS_FILE } from '../../src/lib/generated-intake';
import { approvedListings } from '../approved-listings';
import { LIMIT_BYTES, checkSize } from '../size-guard';
import { Google, getAccessToken, loadConfig } from './google';
import { liveSite, type LiveSite } from './live-site';
import { SheetChanged, assertCurrent, summaryOk, writeRows } from './office-return';
import { SITE, authoredIndex } from './plan';
import { publishBuild, type Build, type BuildSource } from './publish-build';
import { HeaderError } from './rules';
import { summaryFailed, writeSummary } from './summary';

const authored = authoredIndex(authoredListingEntries);

/** Everything but the photos of Sheet listings, with room to grow. The check after the build is the real limit. */
export const SITE_BYTES = 20 * 1024 * 1024;

/** The server still holds a listing that this run would remove without permission. Nothing was uploaded. */
export class WithdrawalRefused extends Error {}
class OverCapacity extends Error {}

export interface OfficeOptions {
  source: BuildSource & Pick<Google, 'batchUpdate'>;
  site: LiveSite;
  apply: boolean;
  media: string;
  outFile: string;
  dist: string;
  build(): Promise<void>;
  upload(withdrawals: string[]): Promise<void>;
  now?: () => Date;
  limit?: number;
}

async function assertBuilt(dist: string, { catalogue }: Build) {
  const routes = [...catalogue.authored.map((id) => authored.get(id)!.listing.routeKey), ...catalogue.listings.map(({ routeKey }) => routeKey)];
  for (const page of ['index.html', 'publicadas.json', ...routes.map((route) => `${route}/index.html`)]) {
    const file = await stat(join(dist, 'inmuebles', page));
    if (!file.isFile() || !file.size) throw new Error('Missing built page');
  }
}

type Step = 'read' | 'build' | 'check' | 'upload' | 'answer';

const UNCHANGED = 'La web sigue como estaba.';
/** Read by the office on the control tab: what happened to the site, and who can fix it. */
function explain(step: Step, error: unknown): string {
  if (error instanceof HeaderError) return `No se pudo actualizar: revisa estas columnas de la hoja, faltan o están repetidas: ${error.columns.join(', ')}. ${UNCHANGED}`;
  if (error instanceof SheetChanged) return `No se actualizó: alguien cambió «Publicar en web» mientras se preparaba. ${UNCHANGED} Vuelve a pedirla.`;
  if (error instanceof OverCapacity) return `No se actualizó: la web no cabe en el servidor. ${UNCHANGED} Retira alguna vivienda o avisa al responsable técnico.`;
  if (error instanceof WithdrawalRefused) return `No se actualizó: en el servidor hay una vivienda que la hoja no explica. ${UNCHANGED} Avisa al responsable técnico.`;
  if (step === 'upload') return 'La subida se interrumpió y la web puede haber quedado a medias. Avisa al responsable técnico.';
  if (step === 'answer') return 'La web se actualizó, pero faltan respuestas por escribir en la hoja. Se completarán en la próxima actualización.';
  return `No se pudo actualizar por un problema técnico. ${UNCHANGED} Si se repite, avisa al responsable técnico.`;
}

/** A row can only affect its own listing. What stops a run is Google, the build, the capacity or the server. */
export async function runOffice(o: OfficeOptions): Promise<void> {
  const now = o.now ?? (() => new Date());
  const limit = o.limit ?? LIMIT_BYTES;
  let step: Step = 'read';
  try {
    const build = await publishBuild({
      source: o.source, site: o.site, media: o.media, outFile: o.outFile, authored, baseline: approvedListings,
      budget: limit - SITE_BYTES,
    });
    step = 'build';
    await o.build();
    await assertBuilt(o.dist, build);
    const size = await checkSize(o.dist, limit);
    if (!size.ok) throw new OverCapacity();
    if (!o.apply) return;
    step = 'check';
    await assertCurrent(o.source, build);
    step = 'upload';
    await o.upload(build.decision.withdrawals);
    step = 'answer';
    await writeRows(o.source, build);
    await writeSummary(o.source, summaryOk(build, size.total, size.limit, now()));
  } catch (error) {
    if (o.apply) await writeSummary(o.source, summaryFailed(explain(step, error), now()));
    throw error;
  }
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
    AP_SHEET_MEDIA_DIR: media, ASTRO_TELEMETRY_DISABLED: '1', PUBLIC_SITE_URL: SITE,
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
  let phase = 'the Sheet, Drive or live site read';
  try {
    await runOffice({
      source, site: liveSite, apply, media, dist: 'dist', outFile: SHEET_LISTINGS_FILE,
      async build() {
        buildOfficeSite(media, name => { phase = name; });
        phase = 'the page, capacity and last Sheet checks';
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
