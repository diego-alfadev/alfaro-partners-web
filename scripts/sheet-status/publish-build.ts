import { existsSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { authoredListingEntries } from '../../src/data/listings';
import { SHEET_LISTINGS_FILE, parseSheetListings } from '../../src/lib/generated-intake';
import type { Listing } from '../../src/lib/listings';
import { approvedListings } from '../approved-listings';
import { ConfigError, Google, HttpError, NetworkError, getAccessToken, loadConfig } from './google';
import { sheetListing } from './listing';
import { isInside, producePhotos, resolveReal, type PhotoSource } from './photos';
import {
  authoredIndex,
  diffCatalogue,
  formatDiff,
  planRows,
  selectRows,
  type AuthoredInfo,
  type CatalogueDiff,
  type DriveLookup,
  type RowPlan,
} from './plan';
import { HeaderError, MIN_PHOTOS, buildHeaderMap } from './rules';

const SHEET = "'Hoja 1'";
const REPO_ROOT = resolve(import.meta.dirname, '..', '..');
const USAGE = 'Usage: bun scripts/sheet-status/publish-build.ts [--diff-only]';

export interface BuildSource extends DriveLookup, PhotoSource {
  batchGet(ranges: string[]): Promise<unknown[][][]>;
}

export interface BuildOptions {
  source: BuildSource;
  /** Where the Sheet photos end up; null reads and prints the diff without downloading or writing. */
  media: string | null;
  outFile: string;
  authored: ReadonlyMap<string, AuthoredInfo>;
  /** Ids production serves today besides their authored readiness (scripts/approved-listings.ts). */
  approved: readonly string[];
  log?: (line: string) => void;
  /** The office run checks the final selection after photo decoding, before swapping either output. */
  beforeWrite?: (rows: unknown[][], plans: RowPlan[], diff: CatalogueDiff) => Promise<void>;
}

/** The swap replaces the whole folder, so it must only ever hold what a previous run produced. */
async function assertMediaFolder(media: string): Promise<void> {
  if (!existsSync(media)) return;
  const refuse = () => {
    throw new ConfigError('AP_SHEET_MEDIA_DIR must be absent, empty, or hold only ap-… folders from a previous run.');
  };
  if (!(await lstat(media)).isDirectory()) refuse();
  for (const entry of await readdir(media, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^ap-[a-z0-9]{4,6}$/.test(entry.name)) refuse();
  }
}

const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(2)} MB`;

function rowState(plan: RowPlan): string {
  const origin = plan.authored === 'none' ? 'Sheet' : plan.authored === 'ready' ? 'authored' : 'authored, not ready';
  const id = plan.identity ? ` ${plan.identity.publicId} (${origin})` : '';
  const state = plan.missing.length ? `missing ${plan.missing.map((m) => m.code).join(',')}` : 'complete';
  return `row ${plan.row}:${id} ${plan.fields.checked ? 'checked' : 'not checked'}, ${state}`;
}

/**
 * Reads everything and produces every photo into a staging folder first; only then swaps the media
 * folder and writes the listings file, so a failed read never leaves a partial or empty catalogue.
 */
export async function publishBuild(options: BuildOptions): Promise<{ diff: CatalogueDiff; written: boolean }> {
  const { source, media, outFile, authored, approved } = options;
  const log = options.log ?? console.log;
  if (media !== null) await assertMediaFolder(media);
  const [rows = []] = await source.batchGet([SHEET]);
  const plans = await planRows(rows, buildHeaderMap(rows[0] ?? []), source, authored);
  for (const plan of plans) log(rowState(plan));
  const selected = selectRows(plans);
  const live = approved.filter((id) => authored.get(id)?.ready);

  if (media === null) {
    const diff = diffCatalogue(live, [...selected.sheet, ...selected.authored], plans);
    for (const line of formatDiff(diff)) log(line);
    log('diff only: nothing downloaded or written');
    return { diff, written: false };
  }

  await mkdir(dirname(media), { recursive: true });
  const staging = await mkdtemp(join(dirname(media), `.${basename(media)}-staging-`));
  const tmpFile = `${outFile}.tmp-${process.pid}`;
  let swapped = false;
  try {
    const built: { plan: RowPlan; listing: Listing }[] = [];
    let total = 0;
    for (const plan of selected.sheet) {
      const { publicId } = plan.identity!;
      const out = join(staging, publicId);
      await mkdir(out);
      const result = await producePhotos(source, plan.fields.photosFolderId!, out);
      const bytes = result.photos.reduce((sum, p) => sum + p.large.bytes + p.compact.bytes, 0);
      const { no_access, decode_failed, too_large } = result.skipped;
      log(`${publicId}: photos produced=${result.produced} skipped no_access=${no_access} decode_failed=${decode_failed} too_large=${too_large} size=${mb(bytes)}`);
      if (result.produced < MIN_PHOTOS) {
        plan.missing.push({ code: 'photos_produced', label: `fotos utilizables (${result.produced} de ${MIN_PHOTOS})` });
        log(`${publicId}: dropped, fewer than ${MIN_PHOTOS} usable photos`);
        await rm(out, { recursive: true, force: true });
        continue;
      }
      total += bytes;
      built.push({ plan, listing: sheetListing(plan.fields, plan.identity!, result.photos) });
    }

    const diff = diffCatalogue(live, [...built.map(({ plan }) => plan), ...selected.authored], plans);
    for (const line of formatDiff(diff)) log(line);

    await options.beforeWrite?.(rows, plans, diff);
    const payload = {
      version: 1,
      listings: built.map(({ listing }) => listing),
      authored: selected.authored.map((p) => p.identity!.publicId),
      authoredAvailability: Object.fromEntries(selected.authored.map(p => [p.identity!.publicId, p.fields.availability])),
    };
    parseSheetListings(payload);
    await mkdir(dirname(outFile), { recursive: true });
    await writeFile(tmpFile, `${JSON.stringify(payload, null, 2)}\n`);
    const previous = existsSync(media) ? `${staging}-previous` : null;
    if (previous) await rename(media, previous);
    await rename(staging, media);
    swapped = true;
    if (previous) await rm(previous, { recursive: true, force: true });
    await rename(tmpFile, outFile);
    log(`written: listings=${built.length} authored=${payload.authored.length} photos=${mb(total)}`);
    return { diff, written: true };
  } finally {
    if (!swapped) await rm(staging, { recursive: true, force: true });
    await rm(tmpFile, { force: true });
  }
}

async function mediaFromEnv(value: string | undefined): Promise<string> {
  if (!value?.trim()) throw new ConfigError('AP_SHEET_MEDIA_DIR is not set (folder for the Sheet photos, outside src/assets).');
  const target = await resolveReal(value.trim());
  if (isInside(await resolveReal(join(REPO_ROOT, 'src', 'assets')), target)) {
    throw new ConfigError('AP_SHEET_MEDIA_DIR must not be inside src/assets (scripts/optimize_media.py would adopt the files).');
  }
  if (isInside(target, await resolveReal(REPO_ROOT))) throw new ConfigError('AP_SHEET_MEDIA_DIR must not be the repository or contain it.');
  return target;
}

async function main(args: string[]): Promise<number> {
  if (args.some((arg) => arg !== '--diff-only')) throw new ConfigError(USAGE);
  const config = loadConfig(process.env);
  const media = args.includes('--diff-only') ? null : await mediaFromEnv(process.env.AP_SHEET_MEDIA_DIR);
  const source = new Google(await getAccessToken(config.account), config.sheetId);
  await publishBuild({
    source,
    media,
    outFile: join(REPO_ROOT, SHEET_LISTINGS_FILE),
    authored: authoredIndex(authoredListingEntries),
    approved: approvedListings,
  });
  return 0;
}

if (import.meta.main) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      const known = error instanceof ConfigError || error instanceof HeaderError
        || error instanceof HttpError || error instanceof NetworkError;
      const name = error instanceof Error ? error.name : 'unknown';
      console.error(known ? (error as Error).message : `Unexpected ${name}; details withheld because logs are public.`);
      console.error(`${SHEET_LISTINGS_FILE} and the media folder were left as they were.`);
      process.exitCode = 1;
    },
  );
}
