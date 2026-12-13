import { expect, test } from 'bun:test';
import { canPublishListing, factsFrom, marketNotice, withFacts, zonePage } from '../../lib/listings';
import { authoredListingEntries } from './index';
import { ibizaRetiroCopy, ibizaRetiroListing } from './ibiza-retiro-ap-l8v3';

test('the approved facts reproduce the approved page word for word', () => {
  expect(ibizaRetiroListing.editorial.summary)
    .toBe('88 m², dos dormitorios y dos baños. Una cocina con isla conecta el comedor con la zona de estar.');
  expect(ibizaRetiroListing.editorial.highlights).toEqual(['Cocina con isla', 'Dos dormitorios y dos baños', 'Amueblada y equipada']);
  expect(ibizaRetiroListing.editorial.introduction.body).toContain('El pasillo conecta este espacio con dos dormitorios y dos baños.\n\n');
  expect(withFacts({ listing: ibizaRetiroListing, copy: ibizaRetiroCopy }, factsFrom(ibizaRetiroListing))).toEqual(ibizaRetiroListing);
});

test('new facts reach the numbers inside the copy; narrative, photos and contact stay', () => {
  const changed = withFacts({ listing: ibizaRetiroListing, copy: ibizaRetiroCopy }, {
    ...factsFrom(ibizaRetiroListing), availability: 'reserved', price: { amount: 990000, currency: 'EUR' },
    area: { squareMeters: 90.5, measurement: 'unspecified' }, rooms: { bedrooms: 3, bathrooms: 1 },
  });
  expect(changed.editorial.summary).toBe('90,5 m², tres dormitorios y un baño. Una cocina con isla conecta el comedor con la zona de estar.');
  expect(changed.editorial.highlights[1]).toBe('Tres dormitorios y un baño');
  expect(changed.editorial.introduction.body).toContain('con tres dormitorios y un baño.');
  expect(JSON.stringify(changed)).not.toMatch(/88 m²|[Dd]os (dormitorios|baños)/);
  expect([changed.price.amount, changed.availability]).toEqual([990000, 'reserved']);
  for (const key of ['media', 'contact', 'features', 'routeKey'] as const) expect(changed[key]).toEqual(ibizaRetiroListing[key]!);
  expect(changed.editorial.title).toBe(ibizaRetiroListing.editorial.title);
});

test('every authored listing the Sheet can publish derives its numbers from the facts', () => {
  const ready = authoredListingEntries.filter(({ listing, readiness }) => canPublishListing(listing, readiness));
  expect(ready.map(({ listing }) => listing.publicId)).toEqual(['ap-l8v3']);
  for (const entry of ready) expect(entry.copy).toBeFunction();
});

test('only a listing that is gone carries a notice, and each one links to its own area', () => {
  expect((['available', 'reserved', 'sold', 'unconfirmed'] as const).map(marketNotice)).toEqual([null, 'Reservada', 'Vendida', null]);
  const at = (neighborhood: string, district: string) => zonePage({ ...ibizaRetiroListing.location, neighborhood, district });
  expect([at('Ibiza', 'Retiro'), at('Jerónimos', 'Retiro'), at('Goya', 'Salamanca'), at('Trafalgar', 'Chamberí')])
    .toEqual(['zonas/ibiza/', 'zonas/retiro/', 'zonas/barrio-de-salamanca/', null]);
});
