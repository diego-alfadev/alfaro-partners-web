import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ibizaRetiroListing } from '../../src/data/listings/ibiza-retiro-ap-l8v3';
import { factsFrom } from '../../src/lib/listings';
import type { LiveSite } from './live-site';
import { pageUrl } from './plan';
import { HEADERS, type HeaderKey } from './rules';

/** Fictional rows shared by the office tests. */
export const IBIZA = 'ibiza-retiro-madrid-ap-l8v3';
export const LINKS = ['0f8fad5b-d9cb-469f-a165-70867728950e', '7c9e6679-7425-40de-944b-e07fc1f90ae7', '11111111-2222-4333-8444-555555555555']
  .map((uuid) => `https://example.test/${uuid}`);
export const SALE = 'ibiza-retiro-madrid-ap-6316e0';
export const OTHER = 'ibiza-retiro-madrid-ap-c812e1';
export const header = Object.values(HEADERS) as unknown[];

const base: Record<HeaderKey, unknown> = {
  address: 'Ficticia 33', neighborhood: 'Ibiza', price: 250000, area: 85, rooms: 2, bathrooms: 1,
  link: LINKS[1], publish: true, availability: 'Disponible', energyRating: 'C', energyConsumption: 100, energyEmissions: 15,
  certificate: 'a'.repeat(22), photosFolder: 'b'.repeat(22), status: '', finalUrl: '',
};
export const row = (patch: Partial<Record<HeaderKey, unknown>> = {}) =>
  (Object.keys(HEADERS) as HeaderKey[]).map((key) => ({ ...base, ...patch })[key]);
export const ibizaRow = (patch: Partial<Record<HeaderKey, unknown>> = {}) =>
  row({ link: LINKS[2], finalUrl: pageUrl(IBIZA), photosFolder: '', energyRating: '', energyConsumption: '', energyEmissions: '', ...patch });
export const cellOf = (cells: unknown[], key: HeaderKey) => cells[(Object.keys(HEADERS) as HeaderKey[]).indexOf(key)];

export const heic = readFileSync(join(import.meta.dirname, 'fixtures/synthetic-400x300-orientation6.heic'));

export const firstVisit: LiveSite = {
  async catalogue() { return null; },
  async file() { throw new Error('Nothing to recover'); },
};
export const ibizaLive = { version: 1, listings: [], authored: ['ap-l8v3'], authoredFacts: { 'ap-l8v3': factsFrom(ibizaRetiroListing) } };
