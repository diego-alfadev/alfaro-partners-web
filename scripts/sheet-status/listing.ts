import { squareMeters, type Listing, type OfficeFacts, type ListingImage } from '../../src/lib/listings';
import type { ManifestEntry } from './photos';
import { ENERGY_RATINGS, MIN_PHOTOS, type Covered, type Identity, type OptionalKey, type Place, type RowFields } from './rules';

type Contact = Listing['contact'];

export const GENERIC_CONTACT: Contact = {
  kind: 'team', name: 'Alfaro & Partners', role: 'Representación inmobiliaria',
  portrait: null, profileUrl: null,
  email: 'hola@alfaropartners.es', phone: '+34672504642',
};

const KNOWN_CONTACTS: Contact[] = [
  GENERIC_CONTACT,
  {
    name: 'Augusto Zeolite', role: 'Agente de Representación',
    portrait: { url: '/images/partners/augusto-zeolite.webp', width: 761, height: 1279 },
    profileUrl: '/partners/augusto-zeolite/',
    email: 'augusto@alfaropartners.es', phone: '+34624451948',
  },
];

export function contactFor(value: unknown): Contact {
  const name = typeof value === 'string' ? value.trim().toLowerCase() : '';
  const found = KNOWN_CONTACTS.find((contact) => contact.name.toLowerCase() === name) ?? GENERIC_CONTACT;
  return structuredClone(found);
}

const plain = (value: string) => value.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
const capitalize = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

const NAMED_FLOORS: Record<string, string> = {
  bajo: 'Bajo', baja: 'Bajo', entreplanta: 'Entreplanta', principal: 'Principal',
  atico: 'Ático', semisotano: 'Semisótano', sotano: 'Sótano',
};
const MAX_FLOOR = 60;

/** Floor only: a door letter after the number ("3º D") would narrow the address, so it is dropped. */
export function floorLabel(value: unknown): string | null {
  if (typeof value === 'number') {
    if (!Number.isInteger(value) || value < 0 || value > MAX_FLOOR) return null;
    return value === 0 ? 'Bajo' : `${value}ª`;
  }
  if (typeof value !== 'string') return null;
  const match = plain(value).match(/^(\d{1,2}|[a-z]+)\s*[ºª°oa]?(?:\s+[a-z]{1,4})?$/);
  if (!match) return null;
  const head = match[1]!;
  if (/^\d+$/.test(head)) return floorLabel(Number(head));
  return NAMED_FLOORS[head] ?? null;
}

const ORIENTATIONS = new Set(['exterior', 'interior', 'norte', 'sur', 'este', 'oeste', 'noreste', 'nordeste', 'noroeste', 'sureste', 'suroeste']);

function orientationLabel(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const words = plain(value).split(/[\s,/-]+/).filter((word) => word && word !== 'y');
  if (words.length === 0 || !words.every((word) => ORIENTATIONS.has(word))) return null;
  return capitalize(words.join(', '));
}

const YES = new Set(['si', 'x', 'yes', 'true']);
const isYes = (value: unknown) => value === true || (typeof value === 'string' && YES.has(plain(value)));

const FEATURES: { key: OptionalKey; label: string; value: (cell: unknown) => string | null; flag: boolean }[] = [
  { key: 'floor', label: 'Planta', value: floorLabel, flag: false },
  ...([
    ['elevator', 'Ascensor'], ['terrace', 'Terraza'], ['garage', 'Garaje'], ['storage', 'Trastero'],
  ] as const).map(([key, label]) => ({ key, label, value: (cell: unknown) => (isYes(cell) ? 'Sí' : null), flag: true })),
  { key: 'orientation', label: 'Orientación', value: orientationLabel, flag: false },
  ...([
    ['porter', 'Portería'], ['airConditioning', 'Aire acondicionado'], ['heating', 'Calefacción'],
  ] as const).map(([key, label]) => ({ key, label, value: (cell: unknown) => (isYes(cell) ? 'Sí' : null), flag: true })),
];

export function featuresFor(optional: RowFields['optional']): { label: string; value: string }[] {
  return FEATURES.flatMap(({ key, label, value }) => {
    const shown = value(optional[key]);
    return shown ? [{ label, value: shown }] : [];
  });
}

const amenities = (optional: RowFields['optional']) =>
  FEATURES.filter(({ key, flag }) => flag && isYes(optional[key])).map(({ label }) => label.toLowerCase());

const joinEs = (items: string[]) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} y ${items.at(-1)}`);
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const placeName = (place: Place) =>
  place.neighborhood.includes(place.district) ? place.neighborhood : `${place.neighborhood}, ${place.district}`;
const placeSentence = (place: Place) =>
  place.neighborhood.startsWith('Barrio') ? `el ${place.neighborhood} (Madrid)` : `el barrio de ${place.neighborhood} (${place.district}, Madrid)`;

function editorial(place: Place, area: number, bedrooms: number, bathrooms: number, optional: RowFields['optional']): Listing['editorial'] {
  const where = placeName(place);
  const m2 = squareMeters(area);
  const baths = count(bathrooms, 'baño', 'baños');
  const rooms = bedrooms === 0 ? 'estudio' : count(bedrooms, 'dormitorio', 'dormitorios');
  const extras = amenities(optional);
  const body = `Vivienda en venta en ${placeSentence(place)}, con ${m2}, ${rooms} y ${baths}.`
    + (extras.length ? ` Dispone de ${joinEs(extras)}.` : '');
  return bedrooms === 0
    ? {
      title: `Estudio en ${where}`,
      summary: `Estudio de ${m2} y ${baths} en ${where} (Madrid).`,
      highlights: [m2, 'Estudio', baths],
      introduction: { title: 'La vivienda, en datos.', body },
    }
    : {
      title: `Vivienda de ${rooms} en ${where}`,
      summary: `${m2}, ${rooms} y ${baths} en ${where} (Madrid).`,
      highlights: [m2, rooms, baths],
      introduction: { title: 'La vivienda, en datos.', body },
    };
}

const isNumber = (value: unknown, min: number, strict = false): value is number =>
  typeof value === 'number' && Number.isFinite(value) && (strict ? value > min : value >= min);

const energyOf = (fields: RowFields): Listing['energy'] => ({
  rating: fields.energyRating as NonNullable<Listing['energy']['rating']>,
  consumptionKwhPerSquareMeterYear: fields.energyConsumption as number,
  emissionsKgPerSquareMeterYear: fields.energyEmissions as number,
});

/**
 * Every Sheet photo carries the same scene: the gallery labels a photo only when its scene differs
 * from the previous one, so a single scene shows one neutral label ("Recorrido") instead of
 * room names nobody has checked.
 */
const SCENE: ListingImage['scene'] = 'circulation';

export function sheetListing(fields: RowFields, identity: Identity, photos: ManifestEntry[]): Listing {
  const { place, availability, price, area, rooms, bathrooms, energyRating, energyConsumption, energyEmissions } = fields;
  if (!place) throw new Error('Row has no recognised barrio.');
  if (!availability) throw new Error('Row has no availability.');
  if (!isNumber(price, 0, true)) throw new Error('Row has no valid price.');
  if (!isNumber(area, 0, true) || !isNumber(rooms, 0) || !isNumber(bathrooms, 1)) throw new Error('Row has no valid area or rooms.');
  if (!ENERGY_RATINGS.includes(energyRating) || !isNumber(energyConsumption, 0) || !isNumber(energyEmissions, 0)) {
    throw new Error('Row has no valid energy data.');
  }
  if (photos.length < MIN_PHOTOS) throw new Error(`Row has ${photos.length} photos, needs ${MIN_PHOTOS}.`);

  const where = placeName(place);
  const root = `/inmuebles/media/${identity.publicId}`;
  const gallery: ListingImage[] = photos.map((photo, index) => ({
    id: photo.name,
    alt: `Fotografía ${index + 1} de ${photos.length} de la vivienda en ${where}`,
    scene: SCENE,
    large: { url: `${root}/${photo.large.file}`, width: photo.large.width, height: photo.large.height },
    compact: { url: `${root}/${photo.compact.file}`, width: photo.compact.width, height: photo.compact.height },
  }));
  const features = featuresFor(fields.optional);

  return {
    publicId: identity.publicId,
    routeKey: identity.routeKey,
    supplier: 'arctempus',
    propertyType: 'apartment',
    transaction: 'sale',
    availability,
    location: { displayName: `${where}, Madrid`, neighborhood: place.neighborhood, district: place.district, city: 'Madrid', precision: 'neighborhood' },
    price: { amount: price, currency: 'EUR' },
    area: { squareMeters: area, measurement: 'unspecified' },
    rooms: { bedrooms: rooms, bathrooms },
    energy: energyOf(fields),
    editorial: editorial(place, area, rooms, bathrooms, fields.optional),
    ...(features.length ? { features } : {}),
    media: { hero: gallery[0]!, gallery, film: null, virtualTour: null, slides: null, dossier: null, floorPlan: null },
    contact: contactFor(fields.optional.contact),
  };
}

/** What an authored listing already proves, so the Sheet does not have to repeat it. */
export function authoredCoverage(listing: Listing): Covered {
  const { rating, consumptionKwhPerSquareMeterYear, emissionsKgPerSquareMeterYear } = listing.energy;
  return {
    energy: rating !== null && consumptionKwhPerSquareMeterYear !== undefined && emissionsKgPerSquareMeterYear !== undefined,
    photos: listing.media.gallery.length >= MIN_PHOTOS,
  };
}

/** The Sheet's facts for an authored page. Energy stays as verified there unless the Sheet brings its own. */
export function authoredFacts(fields: RowFields, listing: Listing): OfficeFacts {
  return {
    availability: fields.availability!,
    price: { amount: fields.price as number, currency: 'EUR' },
    area: { ...listing.area, squareMeters: fields.area as number },
    rooms: { bedrooms: fields.rooms as number, bathrooms: fields.bathrooms as number },
    energy: fields.energyRating === '' ? listing.energy : energyOf(fields),
  };
}
