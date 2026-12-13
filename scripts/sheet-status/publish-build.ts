import { existsSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import sharp from 'sharp';
import { parseCatalogue, parseSheetListings, type Catalogue } from '../../src/lib/generated-intake';
import { factsFrom, type Listing } from '../../src/lib/listings';
import { ConfigError } from './google';
import { authoredFacts, sheetListing } from './listing';
import type { LiveSite } from './live-site';
import { producePhotos, type PhotoSource } from './photos';
import { decide, isReady, planRows, type AuthoredInfo, type Decision, type DriveLookup, type LiveRoutes, type RowPlan } from './plan';
import { MIN_PHOTOS, buildHeaderMap } from './rules';

export const SHEET = "'Hoja 1'";

export interface BuildSource extends DriveLookup, PhotoSource {
  batchGet(ranges: string[]): Promise<unknown[][][]>;
}

export interface BuildOptions {
  source: BuildSource;
  site: LiveSite;
  /** Where the Sheet photos end up. */
  media: string;
  outFile: string;
  authored: ReadonlyMap<string, AuthoredInfo>;
  /** Authored ids that are live before the first office run (scripts/approved-listings.ts). */
  baseline: readonly string[];
  /** Bytes the photos of Sheet listings may take. */
  budget: number;
}

export interface Build {
  rows: unknown[][];
  plans: RowPlan[];
  decision: Decision;
  live: LiveRoutes;
  catalogue: Catalogue;
  firstRun: boolean;
  /** Photo bytes of each Sheet listing that goes out. */
  photoBytes: number[];
}

/** The swap replaces the whole folder, so it must only ever hold what a previous run produced. */
async function assertMediaFolder(media: string): Promise<void> {
  if (!existsSync(media)) return;
  const refuse = () => {
    throw new ConfigError('The photo folder must be absent, empty, or hold only ap-… folders from a previous run.');
  };
  if (!(await lstat(media)).isDirectory()) refuse();
  for (const entry of await readdir(media, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^ap-[a-z0-9]{4,6}$/.test(entry.name)) refuse();
  }
}

async function liveCatalogue({ site, authored, baseline }: BuildOptions): Promise<{ live: Catalogue; firstRun: boolean }> {
  const raw = await site.catalogue();
  if (raw !== null) return { live: parseCatalogue(raw), firstRun: false };
  const facts = Object.fromEntries(baseline.map((id) => [id, factsFrom(authored.get(id)!.listing)]));
  return { live: { listings: [], authored: [...baseline], authoredFacts: facts }, firstRun: true };
}

/** An interrupted upload can leave a photo cut short, which still opens: its declared length gives it away. */
async function isIntact(bytes: Uint8Array, { width, height }: { width: number; height: number }): Promise<boolean> {
  const buffer = Buffer.from(bytes);
  if (buffer.length < 12 || buffer.readUInt32LE(4) + 8 !== buffer.length) return false;
  const found = await sharp(buffer).metadata().catch(() => null);
  return found?.format === 'webp' && found.width === width && found.height === height;
}

/**
 * A row in conflict keeps its last good page, so its photos come back from the site itself, byte for byte.
 * A photo the server lost is left out while enough remain: it must not stop the other rows.
 */
async function recover(site: LiveSite, listing: Listing, out: string): Promise<{ listing: Listing; bytes: number }> {
  await mkdir(out);
  let total = 0;
  const gallery: Listing['media']['gallery'] = [];
  for (const photo of listing.media.gallery) {
    const files = [];
    for (const variant of [photo.large, photo.compact]) {
      const bytes = await site.file(variant.url);
      if (bytes && await isIntact(bytes, variant)) files.push({ name: basename(variant.url), bytes });
    }
    if (files.length < 2) continue;
    for (const { name, bytes } of files) {
      await writeFile(join(out, name), bytes);
      total += bytes.length;
    }
    gallery.push(photo);
  }
  if (gallery.length < MIN_PHOTOS) throw new Error('The photos of a published listing are no longer on the site.');
  const hero = gallery.some(({ id }) => id === listing.media.hero.id) ? listing.media.hero : gallery[0]!;
  return { listing: { ...listing, media: { ...listing.media, hero, gallery } }, bytes: total };
}

/** Null when the photos or the data of this row cannot make a page; the reason is added to the row. */
async function buildListing(source: BuildSource, plan: RowPlan, out: string): Promise<{ listing: Listing; bytes: number } | null> {
  await mkdir(out);
  const { photos, produced } = await producePhotos(source, plan.fields.photosFolderId!, out);
  if (produced < MIN_PHOTOS) {
    plan.missing.push({ code: 'photos_produced', label: `fotos que se puedan abrir (${produced} de ${MIN_PHOTOS})` });
  } else {
    try {
      const listing = sheetListing(plan.fields, plan.identity!, photos);
      parseSheetListings({ version: 1, listings: [listing] });
      return { listing, bytes: photos.reduce((sum, photo) => sum + photo.large.bytes + photo.compact.bytes, 0) };
    } catch {
      plan.missing.push({ code: 'invalid', label: 'datos de la ficha (consulta al responsable técnico)', review: true });
    }
  }
  await rm(out, { recursive: true, force: true });
  return null;
}

/**
 * Decides row by row and produces every photo into a staging folder; only then swaps the photo folder
 * and writes the listings file, so a failed read never leaves a partial or empty catalogue.
 */
export async function publishBuild(options: BuildOptions): Promise<Build> {
  const { source, site, media, outFile, authored, budget } = options;
  await assertMediaFolder(media);
  const [rows = []] = await source.batchGet([SHEET]);
  const map = buildHeaderMap(rows[0] ?? []);
  const { live: published, firstRun } = await liveCatalogue(options);
  const live = new Map([
    ...published.authored.map((id) => [id, authored.get(id)!.listing.routeKey] as const),
    ...published.listings.map(({ publicId, routeKey }) => [publicId, routeKey] as const),
  ]);
  const plans = await planRows(rows, map, source, authored, live);

  await mkdir(dirname(media), { recursive: true });
  const staging = await mkdtemp(join(dirname(media), `.${basename(media)}-staging-`));
  const tmpFile = `${outFile}.tmp-${process.pid}`;
  let swapped = false;
  try {
    const built = new Map<string, { listing: Listing; bytes: number }>();
    for (const plan of plans.filter((item) => isReady(item) && !item.authored)) {
      const id = plan.identity!.publicId;
      const result = await buildListing(source, plan, join(staging, id));
      if (result) built.set(id, result);
    }
    const heldListings = new Map<string, { listing: Listing; bytes: number }>();
    const decideAndRecover = async () => {
      const decision = decide(plans, live, firstRun);
      for (const id of decision.held) {
        const listing = published.listings.find(({ publicId }) => publicId === id);
        if (listing && !heldListings.has(id)) heldListings.set(id, await recover(site, listing, join(staging, id)));
      }
      return decision;
    };
    await decideAndRecover();

    // What is already live has its place; new listings fill the rest in Sheet order.
    let free = budget - [...heldListings.values()].reduce((sum, { bytes }) => sum + bytes, 0);
    const byPriority = [...built].sort(([a], [b]) => Number(live.has(b)) - Number(live.has(a)));
    for (const [id, { bytes }] of byPriority) {
      if (!live.has(id) && bytes > free) {
        plans.find(({ identity }) => identity?.publicId === id)!.missing.push({ code: 'capacity', label: 'espacio en la web' });
        built.delete(id);
        await rm(join(staging, id), { recursive: true, force: true });
      } else free -= bytes;
    }

    // Dropping a new listing can leave the site with nothing but the one about to go.
    const decision = await decideAndRecover();
    const authoredPlans = plans.filter((plan) => plan.authored && decision.outcomes.get(plan) === 'publish');
    const facts = new Map(authoredPlans.map(({ identity, fields }) => [identity!.publicId, authoredFacts(fields, authored.get(identity!.publicId)!.listing)]));
    for (const id of decision.held) if (published.authoredFacts[id]) facts.set(id, published.authoredFacts[id]);
    const sheet = [...built.values(), ...heldListings.values()];
    const payload = {
      version: 1, listings: sheet.map(({ listing }) => listing), authored: [...facts.keys()], authoredFacts: Object.fromEntries(facts),
    };
    const catalogue = parseCatalogue(payload);

    await mkdir(dirname(outFile), { recursive: true });
    await writeFile(tmpFile, `${JSON.stringify(payload, null, 2)}\n`);
    const previous = existsSync(media) ? `${staging}-previous` : null;
    if (previous) await rename(media, previous);
    await rename(staging, media);
    swapped = true;
    if (previous) await rm(previous, { recursive: true, force: true });
    await rename(tmpFile, outFile);
    return { rows, plans, decision, live, catalogue, firstRun, photoBytes: sheet.map(({ bytes }) => bytes) };
  } finally {
    if (!swapped) await rm(staging, { recursive: true, force: true });
    await rm(tmpFile, { force: true });
  }
}
