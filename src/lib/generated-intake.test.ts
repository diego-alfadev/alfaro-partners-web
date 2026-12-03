import { expect, test } from 'bun:test';
import { appendPreviewEntries, appendPreviewTours, appendSheetEntries, parseSheetListings, sheetEntry } from './generated-intake';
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
  const listings = parseSheetListings({ version: 1, listings: [sheetListing()], authored: ['ap-l8v3'] });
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
    null, [], { version: 2, listings: [] }, { version: 1 }, { version: 1, listings: [], authored: [1] },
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
