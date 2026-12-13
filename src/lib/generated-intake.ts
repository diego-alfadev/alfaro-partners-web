import { isDeepStrictEqual } from 'node:util';
import { canPublishListing, factsFrom, listingImages, withFacts, type Listing, type ListingCopy, type OfficeFacts, type ListingReleaseReadiness } from './listings';
import type { TourScript } from './guided-tour';
import { validateReviewIssues, type ReviewIssue } from './review-issues';

type Entry = { listing: Listing; copy?: ListingCopy; readiness: ListingReleaseReadiness; draftNotice: string; reviewIssues?: readonly ReviewIssue[] };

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

/** Written by `bun run office-publish`; gitignored, so CI builds without it until the Sheet pipeline runs. */
export const SHEET_LISTINGS_FILE = '.generated/sheet-listings.json';

const LISTING_KEYS = new Set(['publicId', 'routeKey', 'supplier', 'propertyType', 'transaction', 'availability', 'location',
  'price', 'area', 'rooms', 'energy', 'editorial', 'features', 'media', 'contact']);
const LOCATION_KEYS = new Set(['displayName', 'neighborhood', 'district', 'city', 'precision']);
const SHEET_PUBLIC_ID = /^ap-[a-z0-9]{4,6}$/;
const SHEET_ROUTE_KEY = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SHEET_IMAGE_NAME = /^[a-z-]+$/;
const validAvailability = (value: unknown) =>
  value === 'available' || value === 'reserved' || value === 'sold';
const validIndicator = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0;

const FACT_KEYS = ['availability', 'price', 'area', 'rooms', 'energy'].sort();

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function checkFacts({ availability, energy, price, area, rooms }: Record<string, unknown>, fail: (why: string) => never) {
  if (!validAvailability(availability)) fail('has an invalid availability');
  if (!isRecord(energy) || !['A', 'B', 'C', 'D', 'E', 'F', 'G'].includes(energy.rating as string)
    || !validIndicator(energy.consumptionKwhPerSquareMeterYear) || !validIndicator(energy.emissionsKgPerSquareMeterYear)) {
    fail('has incomplete energy data');
  }
  if (!isRecord(price) || !validIndicator(price.amount) || price.amount === 0 || price.currency !== 'EUR') fail('has an invalid price');
  if (!isRecord(area) || !validIndicator(area.squareMeters) || area.squareMeters === 0) fail('has an invalid area');
  if (!isRecord(rooms) || !validIndicator(rooms.bedrooms) || !validIndicator(rooms.bathrooms)) fail('has invalid rooms');
}

/** Shape check at the site boundary: the file is generated, but it must never widen what a page shows. */
export function parseSheetListings(raw: unknown): Listing[] {
  const fail = (why: string): never => {
    throw new Error(`Invalid ${SHEET_LISTINGS_FILE}: ${why}.`);
  };
  if (!isRecord(raw) || raw.version !== 1 || !Array.isArray(raw.listings)) return fail('expected { version: 1, listings: [...] }');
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
    checkFacts({ availability, energy, price, area: listing.area, rooms: listing.rooms }, (why) => fail(`${publicId} ${why}`));
    if (!isRecord(media) || !Array.isArray(media.gallery) || media.reportImages !== undefined) return fail('invalid media');
    const gallery: unknown[] = media.gallery;
    if (gallery.length < 5 || gallery.length > 15) fail('invalid photo count');
    const photos = new Set<string>();
    for (const image of gallery) {
      if (!isRecord(image) || typeof image.id !== 'string' || !SHEET_IMAGE_NAME.test(image.id) || photos.has(image.id)) {
        return fail('invalid or duplicate photo');
      }
      photos.add(image.id);
      for (const variant of ['large', 'compact']) {
        const source = image[variant];
        if (!isRecord(source) || source.url !== `/inmuebles/media/${publicId}/${image.id}-${variant}.webp`) {
          fail('invalid media URL');
        }
      }
    }
    if (!gallery.some((image) => isDeepStrictEqual(image, media.hero))) fail('cover outside gallery');
  }
  return raw.listings as Listing[];
}

/** The handoff from the Sheet and the public record of what is live share this shape: public facts only. */
export interface Catalogue {
  listings: Listing[];
  authored: string[];
  authoredFacts: Record<string, OfficeFacts>;
}

export function parseCatalogue(raw: unknown): Catalogue {
  const listings = parseSheetListings(raw);
  const fail = (why: string): never => { throw new Error(`Invalid catalogue: ${why}.`); };
  const { authored, authoredFacts } = raw as Record<string, unknown>;
  if (!Array.isArray(authored) || authored.some((id) => typeof id !== 'string' || !SHEET_PUBLIC_ID.test(id))) return fail('authored must be a list of ids');
  if (new Set([...authored, ...listings.map(({ publicId }) => publicId)]).size !== authored.length + listings.length) fail('an id is repeated');
  if (!isRecord(authoredFacts) || !isDeepStrictEqual(Object.keys(authoredFacts).sort(), [...authored].sort())) return fail('authoredFacts must match authored');
  for (const [id, facts] of Object.entries(authoredFacts)) {
    if (!isRecord(facts) || !isDeepStrictEqual(Object.keys(facts).sort(), FACT_KEYS)) return fail(`${id} has unexpected facts`);
    checkFacts(facts, (why) => fail(`${id} ${why}`));
  }
  return { listings, authored, authoredFacts: authoredFacts as Catalogue['authoredFacts'] };
}

/** Read back by the next office run: the last good version of every listing, taken from the pages themselves. */
export function publishedCatalogue(entries: Entry[], generatedIds: ReadonlySet<string>) {
  const live = entries.filter(({ listing, readiness }) => canPublishListing(listing, readiness)).map(({ listing }) => listing);
  const authored = live.filter(({ publicId }) => !generatedIds.has(publicId));
  return {
    version: 1,
    listings: live.filter(({ publicId }) => generatedIds.has(publicId)),
    authored: authored.map(({ publicId }) => publicId),
    authoredFacts: Object.fromEntries(authored.map((listing) => [listing.publicId, factsFrom(listing)])),
  };
}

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

/** Apply the Sheet choice to readiness itself: even direct media lookups see withdrawals. */
export function sheetCatalogue(raw: unknown, preview: Entry[], intake: Entry[]) {
  const { listings: generated, authored: selected, authoredFacts } = parseCatalogue(raw);
  const authored = new Set(selected);

  // Reserve even the legacy identities that were never eligible for PRE.
  const legacyIds = new Set(intake.map(({ listing }) => listing.publicId));
  const legacyRoutes = new Set(intake.map(({ listing }) => listing.routeKey));
  for (const id of authored) {
    const matches = preview.filter(({ listing }) => listing.publicId === id);
    if (legacyIds.has(id) || matches.length !== 1 || !canPublishListing(matches[0]!.listing, matches[0]!.readiness)) {
      throw new Error('Selected authored listing is missing, ambiguous or blocked.');
    }
  }
  const gated = preview.map((entry): Entry => {
    const { listing, readiness } = entry;
    if (authored.has(listing.publicId)) {
      return { ...entry, listing: withFacts(entry, authoredFacts[listing.publicId]!) };
    }
    if (!canPublishListing(listing, readiness)) return entry;
    return { ...entry, readiness: { ready: false, blockers: ['Not selected for publication.'] } };
  });
  const entries = appendSheetEntries(gated, generated.map(sheetEntry));
  if (entries.length !== preview.length + generated.length
    || generated.some(({ publicId, routeKey }) => legacyIds.has(publicId) || legacyRoutes.has(routeKey))) {
    throw new Error('Generated listing collides with an existing identity.');
  }
  const generatedIds = new Set(generated.map(({ publicId }) => publicId));
  return { entries, generatedIds, publicationIds: [...authored, ...generatedIds] };
}
