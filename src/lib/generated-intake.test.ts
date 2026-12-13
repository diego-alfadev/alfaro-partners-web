import { expect, test } from 'bun:test';
import { appendPreviewEntries, appendPreviewTours, appendSheetEntries, parseCatalogue, parseSheetListings, publishedCatalogue, sheetCatalogue, sheetEntry } from './generated-intake';
import { canPublishListing, type Listing } from './listings';
import type { TourScript } from './guided-tour';

const entry = (publicId: string, routeKey = publicId) => ({
  listing: { publicId, routeKey, energy: { rating: 'E' }, availability: 'available' } as Listing,
  readiness: { ready: false, blockers: ['Preview verification pending'] }, draftNotice: 'Preview only',
});

test('empty overlay preserves authored entries and tours', () => {
  const authored = [entry('original')];
  expect(appendPreviewEntries(authored, [])).toEqual(authored);
  const tours = [{ publicId: 'original' } as TourScript];
  expect(appendPreviewTours(tours, [], [])).toEqual(tours);
});

test('a generated PRE entry never becomes publishable even with energy and availability', () => {
  const generated = entry('new');
  const rows = appendPreviewEntries([entry('original')], [generated]);
  expect(rows.map(({ listing }) => listing.publicId)).toEqual(['original', 'new']);
  expect(canPublishListing(generated.listing, generated.readiness)).toBe(false);
  expect(appendPreviewTours([], [{ publicId: 'new' } as TourScript], [generated])).toHaveLength(1);
});

test('IDs, routes, readiness escalation and duplicate batches fail closed', () => {
  const original = entry('original', 'original-route');
  for (const generated of [entry('original'), entry('other', 'original-route'),
    { ...entry('new'), readiness: { ready: true, blockers: [] } },
    { ...entry('new'), readiness: { ready: false, blockers: [] } }]) {
    expect(() => appendPreviewEntries([original], [generated])).toThrow();
  }
  expect(() => appendPreviewEntries([], [entry('new'), entry('new')])).toThrow();
});

test('tours cannot replace an original or appear without their generated listing', () => {
  const tour = { publicId: 'new' } as TourScript;
  expect(() => appendPreviewTours([tour], [tour], [entry('new')])).toThrow();
  expect(() => appendPreviewTours([], [tour], [])).toThrow();
  expect(() => appendPreviewTours([], [tour, tour], [entry('new')])).toThrow();
});

test('explicit adoption replaces only the pinned identity without mutating authored entries', () => {
  const original = entry('original');
  const photo = { id: 'living', alt: 'Living', scene: 'living',
    large: { url: '/large.webp', width: 100, height: 80 },
    compact: { url: '/compact.webp', width: 50, height: 40 } };
  original.listing.media = { hero: photo, gallery: [photo] } as Listing['media'];
  const changed = structuredClone(original);
  changed.draftNotice = 'A new preview';
  const result = appendPreviewEntries([original], [changed], [{ publicId: 'original', routeKey: 'original' }]);
  expect(result).toEqual([changed]);
  expect(original.draftNotice).toBe('Preview only');
  expect(result[0]).not.toBe(original);
});

test('adoption cannot change route, drop original tour media or name unknown entries', () => {
  const original = entry('original');
  const photo = { id: 'living', alt: 'Living', scene: 'living',
    large: { url: '/large.webp', width: 100, height: 80 },
    compact: { url: '/compact.webp', width: 50, height: 40 } };
  original.listing.media = { hero: photo, gallery: [photo] } as Listing['media'];
  for (const bad of [
    [{ publicId: 'missing', routeKey: 'missing' }],
    [{ publicId: 'original', routeKey: 'changed' }],
    [{ publicId: 'original', routeKey: 'original' }, { publicId: 'original', routeKey: 'original' }],
  ]) expect(() => appendPreviewEntries([original], [structuredClone(original)], bad)).toThrow();
  const changed = structuredClone(original);
  changed.listing.media.gallery[0]!.large.url = '/different.webp';
  expect(() => appendPreviewEntries([original], [changed], [{ publicId: 'original', routeKey: 'original' }])).toThrow();
});

const sheetPhoto = (publicId: string, name: string) => ({
  id: name, alt: `Fotografía de ${name}`, scene: 'circulation',
  large: { url: `/inmuebles/media/${publicId}/${name}-large.webp`, width: 1800, height: 1200 },
  compact: { url: `/inmuebles/media/${publicId}/${name}-compact.webp`, width: 800, height: 533 },
});

function sheetListing(publicId = 'ap-1a2b3c', routeKey = `ibiza-retiro-madrid-${publicId}`) {
  const gallery = ['foto-a', 'foto-b', 'foto-c', 'foto-d', 'foto-e'].map((name) => sheetPhoto(publicId, name));
  return {
    publicId, routeKey, supplier: 'arctempus', propertyType: 'apartment', transaction: 'sale', availability: 'sold',
    location: { displayName: 'Ibiza, Retiro, Madrid', neighborhood: 'Ibiza', district: 'Retiro', city: 'Madrid', precision: 'neighborhood' },
    price: { amount: 500000, currency: 'EUR' }, area: { squareMeters: 80, measurement: 'unspecified' },
    rooms: { bedrooms: 2, bathrooms: 1 }, energy: { rating: 'D', consumptionKwhPerSquareMeterYear: 100, emissionsKgPerSquareMeterYear: 20 },
    editorial: { title: 'T', summary: 'S', highlights: ['a'], introduction: { title: 'I', body: 'B' } },
    media: { hero: gallery[0], gallery, film: null, virtualTour: null, slides: null, dossier: null, floorPlan: null },
    contact: { kind: 'team', name: 'Alfaro & Partners', role: 'R', portrait: null, profileUrl: null, email: 'hola@alfaropartners.es', phone: '+34672504642' },
  };
}

test('a valid Sheet file parses into publishable entries', () => {
  const listings = parseSheetListings({ version: 1, listings: [sheetListing()] });
  expect(listings.map(({ publicId }) => publicId)).toEqual(['ap-1a2b3c']);
  const entry = sheetEntry(listings[0]!);
  expect(canPublishListing(entry.listing, entry.readiness)).toBe(true);
});

test('Sheet entries are appended without the PRE guard and authored entries win collisions', () => {
  const authored: ReturnType<typeof sheetEntry>[] = [entry('ap-l8v3', 'ibiza-retiro-madrid-ap-l8v3')];
  const fresh = sheetEntry(sheetListing() as unknown as Listing);
  const sameId = sheetEntry(sheetListing('ap-l8v3', 'other-route-ap-l8v3') as unknown as Listing);
  const sameRoute = sheetEntry(sheetListing('ap-9z9z', 'ibiza-retiro-madrid-ap-l8v3') as unknown as Listing);
  const rows = appendSheetEntries(authored, [sameId, fresh, sameRoute]);
  expect(rows.map(({ listing }) => listing.publicId)).toEqual(['ap-l8v3', 'ap-1a2b3c']);
  expect(rows[0]).toBe(authored[0]);
  expect(appendSheetEntries(authored, [])).toBe(authored);
});

test('an invalid Sheet file fails closed', () => {
  const bad: unknown[] = [
    null, [], { version: 2, listings: [] }, { version: 1 },
    { version: 1, listings: [sheetListing(), sheetListing()] },
    { version: 1, listings: [sheetListing('ap-1a2b3c'), sheetListing('ap-4d5e6f', 'ibiza-retiro-madrid-ap-1a2b3c')] },
    { version: 1, listings: [{ ...sheetListing(), address: 'Calle Ficticia 1' }] },
    { version: 1, listings: [{ ...sheetListing(), location: { ...sheetListing().location, street: 'x' } }] },
    { version: 1, listings: [{ ...sheetListing(), availability: 'unconfirmed' }] },
    { version: 1, listings: [{ ...sheetListing(), energy: { rating: null } }] },
    { version: 1, listings: [{ ...sheetListing(), price: { amount: 0, currency: 'EUR' } }] },
    { version: 1, listings: [sheetListing('AP-1', 'x')] },
    { version: 1, listings: [sheetListing('ap-1a2b3c', 'ibiza-ap-9z9z')] },
  ];
  const elsewhere = sheetListing();
  elsewhere.media.gallery[1] = sheetPhoto('ap-l8v3', 'foto-b');
  bad.push({ version: 1, listings: [elsewhere] });
  const outside = sheetListing();
  outside.media.hero = sheetPhoto('ap-1a2b3c', 'foto-z');
  bad.push({ version: 1, listings: [outside] });
  for (const raw of bad) expect(() => parseSheetListings(raw)).toThrow();
});

const readyEntry = (id: string) => sheetEntry(sheetListing(id) as unknown as Listing);
const facts = {
  availability: 'reserved', price: { amount: 450000, currency: 'EUR' }, area: { squareMeters: 81, measurement: 'unspecified' },
  rooms: { bedrooms: 3, bathrooms: 2 }, energy: { rating: 'B', consumptionKwhPerSquareMeterYear: 70, emissionsKgPerSquareMeterYear: 12 },
};
const publication = { version: 1, listings: [sheetListing()], authored: ['ap-1234'], authoredFacts: { 'ap-1234': facts } };

test('only selected, ready entries reach pages and media, without mutating preview or authored facts', () => {
  const selected = readyEntry('ap-1234');
  const omitted = readyEntry('ap-5678');
  const draft = entry('ap-9876');
  const { entries, generatedIds, publicationIds } = sheetCatalogue(structuredClone(publication), [selected, omitted, draft], []);
  expect(entries.map(({ listing }) => listing.publicId)).toEqual(['ap-1234', 'ap-5678', 'ap-9876', 'ap-1a2b3c']);
  expect(entries.filter(({ listing, readiness }) => canPublishListing(listing, readiness))
    .map(({ listing }) => [listing.publicId, listing.availability])).toEqual([['ap-1234', 'reserved'], ['ap-1a2b3c', 'sold']]);
  expect(publicationIds).toEqual(['ap-1234', 'ap-1a2b3c']);
  expect(generatedIds).toEqual(new Set(['ap-1a2b3c']));
  expect(entries[0]!.listing).toMatchObject(facts);
  expect(entries[0]!.listing.media).toBe(selected.listing.media);
  expect(selected.listing.availability).toBe('sold');
  expect(omitted.readiness.ready).toBe(true);
  expect(entries.at(-1)!.listing.media.gallery).toContainEqual(entries.at(-1)!.listing.media.hero);
});

test('an explicit empty selection never falls back to ready authored entries', () => {
  const { entries } = sheetCatalogue({ version: 1, listings: [], authored: [], authoredFacts: {} }, [readyEntry('ap-1234')], []);
  expect(entries.some(({ listing, readiness }) => canPublishListing(listing, readiness))).toBe(false);
});

test('the handoff cannot promote drafts, override readiness, invent identities or silently drop collisions', () => {
  const ready = readyEntry('ap-1234');
  const legacy = readyEntry('ap-5678');
  const draft = entry('ap-9876');
  const invalid = [
    { version: 1, listings: [] },
    { ...publication, authored: ['ap-1234', 'ap-1234'] },
    { ...publication, authored: ['ap-5678'] },
    { ...publication, authored: ['ap-9876'] },
    { ...publication, authored: ['ap-9999'] },
    { ...publication, listings: [sheetListing('ap-1234')] },
    { ...publication, listings: [sheetListing('ap-5678')] },
    { ...publication, listings: [sheetListing('ap-9876')] },
    { ...publication, authoredFacts: { 'ap-1234': { ...facts, availability: 'unconfirmed' } } },
    { ...publication, authoredFacts: { 'ap-1234': { ...facts, price: { amount: '450000', currency: 'EUR' } } } },
    { ...publication, authoredFacts: { 'ap-1234': { ...facts, address: 'Calle Ficticia 1' } } },
    { ...publication, authoredFacts: { 'ap-5678': facts } },
    { ...publication, authoredFacts: {} },
  ];
  for (const raw of invalid) expect(() => sheetCatalogue(raw, [ready, draft], [legacy])).toThrow();
  const blocked = { ...ready, readiness: { ready: true, blockers: ['Pending'] } };
  expect(() => sheetCatalogue(publication, [blocked], [])).toThrow();
  expect(() => sheetCatalogue(publication, [ready, ready], [])).toThrow();
});

test('generated rows need complete energy indicators, distinct photos and exact media URLs', () => {
  const original = sheetListing();
  const duplicate = sheetListing();
  duplicate.media.gallery[4] = duplicate.media.gallery[0]!;
  const unexpected = sheetListing();
  unexpected.media.gallery[1]!.compact.url = '/inmuebles/media/ap-1a2b3c/other/foto-b-compact.webp';
  const alteredHero = sheetListing();
  alteredHero.media.hero = { ...alteredHero.media.hero!, compact: sheetPhoto('ap-1a2b3c', 'foto-z').compact };
  for (const listing of [duplicate, unexpected, alteredHero,
    { ...original, energy: { rating: 'A' } },
    { ...original, media: { ...original.media, gallery: original.media.gallery.slice(0, 4) } },
  ]) expect(() => parseSheetListings({ version: 1, listings: [listing], authored: [] })).toThrow();
});

test('the public record of what is live comes from the pages and is a valid input for the next run', () => {
  const draft = entry('ap-9876');
  const { entries, generatedIds } = sheetCatalogue(publication, [readyEntry('ap-1234'), readyEntry('ap-5678'), draft], []);
  const live = JSON.parse(JSON.stringify(publishedCatalogue(entries, generatedIds)));
  expect(live).toEqual(publication);
  expect(parseCatalogue(live).authoredFacts['ap-1234']!.price.amount).toBe(450000);
});
