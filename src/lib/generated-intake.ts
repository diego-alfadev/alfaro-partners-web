import { listingImages, type Listing, type ListingReleaseReadiness } from './listings';
import type { TourScript } from './guided-tour';
import { validateReviewIssues, type ReviewIssue } from './review-issues';

type Entry = { listing: Listing; readiness: ListingReleaseReadiness; draftNotice: string; reviewIssues?: readonly ReviewIssue[] };

export type PreviewAdoption = { publicId: string; routeKey: string };

/** Only explicit baseline-validated adoptions may replace an authored PRE entry. */
export function appendPreviewEntries(authored: Entry[], generated: Entry[], adoptions: PreviewAdoption[] = []): Entry[] {
  const ids = new Set(authored.map(({ listing }) => listing.publicId));
  const routes = new Set(authored.map(({ listing }) => listing.routeKey));
  const authorized = new Map<string, PreviewAdoption>();
  for (const adoption of adoptions) {
    const matches = authored.filter(({ listing }) => listing.publicId === adoption.publicId);
    if (authorized.has(adoption.publicId) || matches.length !== 1
      || matches[0]!.listing.routeKey !== adoption.routeKey) {
      throw new Error('Generated PRE adoption does not match one authored identity.');
    }
    authorized.set(adoption.publicId, adoption);
  }
  const replacements = new Map<string, Entry>();
  const additions: Entry[] = [];
  for (const entry of generated) {
    validateReviewIssues(entry.reviewIssues, entry.listing);
    const { publicId, routeKey } = entry.listing;
    if (entry.readiness.ready !== false || entry.readiness.blockers.length === 0) {
      throw new Error('Generated PRE entries collide or claim production readiness.');
    }
    const adoption = authorized.get(publicId);
    if (adoption) {
      if (routeKey !== adoption.routeKey || replacements.has(publicId)) {
        throw new Error('Generated PRE adoption is duplicated or changes its route.');
      }
      const original = authored.find(({ listing }) => listing.publicId === publicId)!;
      const images = listingImages(entry.listing);
      for (const before of listingImages(original.listing)) {
        if (!images.some((image) => image.id === before.id
          && image.large.url === before.large.url && image.compact.url === before.compact.url)) {
          throw new Error('Generated PRE adoption removes or changes original tour media.');
        }
      }
      replacements.set(publicId, entry);
    } else {
      if (ids.has(publicId) || routes.has(routeKey)) {
        throw new Error('Generated PRE entries collide or claim production readiness.');
      }
      ids.add(publicId);
      routes.add(routeKey);
      additions.push(entry);
    }
  }
  if (replacements.size !== authorized.size) {
    throw new Error('Generated PRE adoption has no replacement.');
  }
  return [...authored.map((entry) => replacements.get(entry.listing.publicId) ?? entry), ...additions];
}

export function appendPreviewTours(authored: TourScript[], generated: TourScript[], entries: Entry[]): TourScript[] {
  const ids = new Set(authored.map(({ publicId }) => publicId));
  const available = new Set(entries.map(({ listing }) => listing.publicId));
  for (const tour of generated) {
    if (ids.has(tour.publicId) || !available.has(tour.publicId)) {
      throw new Error('Generated PRE tour collides or has no generated listing.');
    }
    ids.add(tour.publicId);
  }
  return [...authored, ...generated];
}

/** Written by `bun run sheet-publish-build`; gitignored, so CI builds without it until the Sheet pipeline runs. */
export const SHEET_LISTINGS_FILE = '.generated/sheet-listings.json';

const LISTING_KEYS = new Set(['publicId', 'routeKey', 'supplier', 'propertyType', 'transaction', 'availability', 'location',
  'price', 'area', 'rooms', 'energy', 'editorial', 'features', 'media', 'contact']);
const LOCATION_KEYS = new Set(['displayName', 'neighborhood', 'district', 'city', 'precision']);
const SHEET_PUBLIC_ID = /^ap-[a-z0-9]{4,6}$/;
const SHEET_ROUTE_KEY = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SHEET_MEDIA_FILE = /^[a-z-]+-(?:large|compact)\.webp$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Shape check at the site boundary: the file is generated, but it must never widen what a page shows. */
export function parseSheetListings(raw: unknown): Listing[] {
  const fail = (why: string): never => {
    throw new Error(`Invalid ${SHEET_LISTINGS_FILE}: ${why}.`);
  };
  if (!isRecord(raw) || raw.version !== 1 || !Array.isArray(raw.listings)) return fail('expected { version: 1, listings: [...] }');
  if (raw.authored !== undefined && (!Array.isArray(raw.authored) || raw.authored.some((id) => typeof id !== 'string'))) {
    fail('authored must be a list of ids');
  }
  const ids = new Set<string>();
  const routes = new Set<string>();
  for (const listing of raw.listings as unknown[]) {
    if (!isRecord(listing)) return fail('a listing is not an object');
    const { publicId, routeKey, location, availability, energy, price, media } = listing;
    if (typeof publicId !== 'string' || !SHEET_PUBLIC_ID.test(publicId)) return fail('a listing has an invalid publicId');
    if (typeof routeKey !== 'string' || !SHEET_ROUTE_KEY.test(routeKey) || !routeKey.endsWith(`-${publicId}`)) fail(`${publicId} has an invalid routeKey`);
    if (ids.has(publicId) || routes.has(routeKey as string)) fail(`${publicId} is duplicated`);
    ids.add(publicId);
    routes.add(routeKey as string);
    if (Object.keys(listing).some((key) => !LISTING_KEYS.has(key))) fail(`${publicId} has an unexpected field`);
    if (!isRecord(location) || Object.keys(location).some((key) => !LOCATION_KEYS.has(key)) || location.precision !== 'neighborhood') {
      fail(`${publicId} has an invalid location`);
    }
    if (!['available', 'reserved', 'sold'].includes(availability as string)) fail(`${publicId} has an invalid availability`);
    if (!isRecord(energy) || !['A', 'B', 'C', 'D', 'E', 'F', 'G'].includes(energy.rating as string)) fail(`${publicId} has no energy rating`);
    if (!isRecord(price) || typeof price.amount !== 'number' || !(price.amount > 0)) fail(`${publicId} has no price`);
    const gallery = isRecord(media) && Array.isArray(media.gallery) ? media.gallery as unknown[] : [];
    const urlOk = (source: unknown) => isRecord(source) && typeof source.url === 'string'
      && source.url.startsWith(`/inmuebles/media/${publicId}/`) && SHEET_MEDIA_FILE.test(source.url.split('/').at(-1)!);
    const imageOk = (image: unknown) => isRecord(image) && urlOk(image.large) && urlOk(image.compact);
    if (gallery.length === 0 || !gallery.every(imageOk)) fail(`${publicId} has invalid photos`);
    const hero = (media as Record<string, unknown>).hero;
    if (!imageOk(hero) || !gallery.some((image) => (image as ListingImageLike).large.url === (hero as ListingImageLike).large.url)) {
      fail(`${publicId} has a cover outside its gallery`);
    }
  }
  return raw.listings as Listing[];
}

type ListingImageLike = { large: { url: string } };

export function sheetEntry(listing: Listing): Entry {
  return { listing, readiness: { ready: true, blockers: [] }, draftNotice: 'Ficha generada desde la hoja de la oficina.' };
}

/** Sheet listings bypass the PRE guard on purpose: they are meant to be publishable. Authored identities win. */
export function appendSheetEntries<E extends Entry>(entries: E[], sheet: E[]): E[] {
  if (sheet.length === 0) return entries;
  const ids = new Set(entries.map(({ listing }) => listing.publicId));
  const routes = new Set(entries.map(({ listing }) => listing.routeKey));
  return [...entries, ...sheet.filter(({ listing }) => !ids.has(listing.publicId) && !routes.has(listing.routeKey))];
}
