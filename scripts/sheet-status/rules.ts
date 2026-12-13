import { createHash } from 'node:crypto';

export const HEADERS = {
  address: 'DIRECCIÓN',
  neighborhood: 'BARRIO',
  price: 'VALOR',
  area: 'MT2',
  rooms: 'HABITACIONES',
  bathrooms: 'BAÑOS',
  link: 'Link Actempus',
  publish: 'Publicar en web',
  energyRating: 'Calificación energética',
  energyConsumption: 'Consumo (kWh/m² año)',
  energyEmissions: 'Emisiones (kg CO₂/m² año)',
  certificate: 'Certificado energético (enlace)',
  photosFolder: 'Carpeta fotos web (enlace)',
  status: 'Estado / Respuesta web',
  availability: 'Disponibilidad',
  finalUrl: 'URL FINAL',
} as const;

export const OPTIONAL_HEADERS = {
  floor: 'Planta',
  elevator: 'Ascensor',
  terrace: 'Terraza',
  garage: 'Garage',
  storage: 'Trastero',
  orientation: 'Orientacion',
  porter: 'Porteria',
  airConditioning: 'Aire acondicionado',
  heating: 'Calefaccion',
  contact: 'Contacto',
} as const;

export type HeaderKey = keyof typeof HEADERS;
export type OptionalKey = keyof typeof OPTIONAL_HEADERS;
export type HeaderMap = Record<HeaderKey, number> & Partial<Record<OptionalKey, number>>;

export const MIN_PHOTOS = 5;
export const ENERGY_RATINGS = ['A', 'B', 'C', 'D', 'E', 'F', 'G'];

export type Access = 'ok' | 'missing' | 'no_access';
export interface DriveFacts {
  certificate: Access;
  photosFolder: Access;
  imageCount: number;
}

export type Availability = 'available' | 'reserved' | 'sold';
const AVAILABILITY: Record<string, Availability> = { disponible: 'available', reservado: 'reserved', vendido: 'sold' };

export interface Place {
  neighborhood: string;
  district: string;
}

export interface Identity {
  publicId: string;
  routeKey: string;
}

export interface Covered {
  energy?: boolean;
  photos?: boolean;
}

export interface RowFields {
  address: string;
  neighborhood: string;
  place: Place | null;
  availability: Availability | null;
  availabilityText: string;
  finalUrl: string;
  optional: Partial<Record<OptionalKey, unknown>>;
  price: unknown;
  area: unknown;
  rooms: unknown;
  bathrooms: unknown;
  link: string;
  checked: boolean;
  /** Only an explicit false asks for a withdrawal; a blank or overwritten cell does not. */
  unchecked: boolean;
  energyRating: string;
  energyConsumption: unknown;
  energyEmissions: unknown;
  certificate: string;
  certificateId: string | null;
  photosFolder: string;
  photosFolderId: string | null;
  status: string;
}

export interface Missing {
  code: string;
  label: string;
  /** The cell has something in it, so the office has to correct it rather than fill it in. */
  review?: true;
}

export class HeaderError extends Error {
  constructor(message: string, readonly columns: string[] = []) {
    super(message);
  }
}

const normalize = (value: unknown) => (typeof value === 'string' ? value.normalize('NFC').trim() : '');

export function buildHeaderMap(headerRow: unknown[]): HeaderMap {
  const positions = new Map<string, number[]>();
  headerRow.forEach((cell, index) => {
    const name = normalize(cell);
    if (name) positions.set(name, [...(positions.get(name) ?? []), index]);
  });
  const map = {} as HeaderMap;
  const problems: string[] = [];
  const columns: string[] = [];
  for (const [key, header] of Object.entries(HEADERS) as [HeaderKey, string][]) {
    const found = positions.get(header.normalize('NFC')) ?? [];
    if (found.length === 1) {
      map[key] = found[0]!;
      continue;
    }
    problems.push(`${found.length ? 'duplicated' : 'missing'} header "${header}"`);
    columns.push(header);
  }
  for (const [key, header] of Object.entries(OPTIONAL_HEADERS) as [OptionalKey, string][]) {
    const found = positions.get(header.normalize('NFC')) ?? [];
    if (found.length > 1) {
      problems.push(`duplicated header "${header}"`);
      columns.push(header);
    } else if (found.length === 1) map[key] = found[0]!;
  }
  if (problems.length) throw new HeaderError(`Sheet header contract broken: ${problems.join('; ')}`, columns);
  return map;
}

const DRIVE_ID = /^[A-Za-z0-9_-]{20,}$/;

export function parseDriveId(value: unknown, kind: 'file' | 'folder'): string | null {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) return null;
  if (DRIVE_ID.test(text)) return text;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.hostname !== 'drive.google.com') return null;
  const pattern = kind === 'file'
    ? /^\/file\/d\/([^/]+)(?:\/.*)?$/
    : /^\/drive(?:\/u\/\d+)?\/folders\/([^/]+)\/?$/;
  const candidate = url.pathname === '/open' ? url.searchParams.get('id') : url.pathname.match(pattern)?.[1];
  return candidate && DRIVE_ID.test(candidate) ? candidate : null;
}

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : '');

const BARRIOS: Record<string, Place> = {
  'ibiza': { neighborhood: 'Ibiza', district: 'Retiro' },
  'salamanca': { neighborhood: 'Barrio de Salamanca', district: 'Salamanca' },
  'salamanca - lista': { neighborhood: 'Lista', district: 'Salamanca' },
  'salamanca - goya': { neighborhood: 'Goya', district: 'Salamanca' },
  'salamanca - guindalera': { neighborhood: 'Guindalera', district: 'Salamanca' },
  // Straddles two barrios of the district, so only the district-wide name is certain.
  'goya - recoletos': { neighborhood: 'Barrio de Salamanca', district: 'Salamanca' },
};

export function resolveBarrio(value: unknown): Place | null {
  const key = text(value).normalize('NFC').toLowerCase().replace(/\s*[-–—]\s*/g, ' - ').replace(/\s+/g, ' ');
  const place = BARRIOS[key];
  return place ? { ...place } : null;
}

export const slugify = (value: string) =>
  value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

const FINAL_ROUTE = /\/inmuebles\/([a-z0-9]+(?:-[a-z0-9]+)*)\/?(?:[?#]|$)/;
const ROUTE_ID = /(?:^|-)(ap-[a-z0-9]{4,6})$/;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export function finalUrlIdentity(value: string): Identity | null {
  const routeKey = value.trim().match(FINAL_ROUTE)?.[1];
  const publicId = routeKey?.match(ROUTE_ID)?.[1];
  return routeKey && publicId ? { publicId, routeKey } : null;
}

export function linkUuid(link: string): string | null {
  let path = link.trim();
  try {
    path = new URL(path).pathname;
  } catch {}
  const last = path.replace(/\/+$/, '').split('/').at(-1)?.toLowerCase() ?? '';
  return UUID.test(last) ? last : null;
}

export function routeKeyFor(place: Place, publicId: string): string {
  const neighborhood = slugify(place.neighborhood);
  const district = slugify(place.district);
  const parts = neighborhood.includes(district) ? [neighborhood] : [neighborhood, district];
  return [...parts, 'madrid', publicId].join('-');
}

export function linkIdentity(fields: RowFields): Identity | null {
  const uuid = linkUuid(fields.link);
  if (!uuid || !fields.place) return null;
  const publicId = `ap-${createHash('sha256').update(uuid).digest('hex').slice(0, 6)}`;
  return { publicId, routeKey: routeKeyFor(fields.place, publicId) };
}

export const deriveIdentity = (fields: RowFields) => finalUrlIdentity(fields.finalUrl) ?? linkIdentity(fields);

export function readRow(cells: unknown[], map: HeaderMap): RowFields {
  const at = (key: HeaderKey) => cells[map[key]];
  const optional: RowFields['optional'] = {};
  for (const key of Object.keys(OPTIONAL_HEADERS) as OptionalKey[]) {
    const index = map[key];
    if (index !== undefined) optional[key] = cells[index];
  }
  return {
    address: text(at('address')),
    neighborhood: text(at('neighborhood')),
    place: resolveBarrio(at('neighborhood')),
    availability: AVAILABILITY[text(at('availability')).toLowerCase()] ?? null,
    availabilityText: text(at('availability')),
    finalUrl: text(at('finalUrl')),
    optional,
    price: at('price'),
    area: at('area'),
    rooms: at('rooms'),
    bathrooms: at('bathrooms'),
    link: text(at('link')),
    checked: at('publish') === true,
    unchecked: at('publish') === false,
    energyRating: text(at('energyRating')).toUpperCase(),
    energyConsumption: at('energyConsumption'),
    energyEmissions: at('energyEmissions'),
    certificate: text(at('certificate')),
    certificateId: parseDriveId(at('certificate'), 'file'),
    photosFolder: text(at('photosFolder')),
    photosFolderId: parseDriveId(at('photosFolder'), 'folder'),
    status: text(at('status')),
  };
}

/** Wide enough for any real listing; outside it there is a missing or an extra zero. */
export const RANGES = {
  price: [10_000, 100_000_000], area: [10, 10_000], rooms: [0, 50], bathrooms: [1, 50], energyConsumption: [0, 5_000], energyEmissions: [0, 5_000],
} as const;
const WHOLE = new Set(['rooms', 'bathrooms']);
const fits = (key: keyof typeof RANGES, value: unknown) => typeof value === 'number' && value >= RANGES[key][0] && value <= RANGES[key][1]
  && (!WHOLE.has(key) || Number.isInteger(value));

const hintFor = (value: unknown) => (typeof value === 'number' ? 'esa cifra no parece correcta' : 'solo el número, sin puntos ni símbolos');

export function evaluateRow(fields: RowFields, drive: DriveFacts, covered: Covered = {}): { missing: Missing[] } {
  const missing: Missing[] = [];
  const need = (ok: boolean, code: string, name: string, value: unknown, hint: string) => {
    if (ok) return;
    missing.push(text(value) === '' ? { code, label: name } : { code, label: `${name} (${hint})`, review: true });
  };
  need(fields.address !== '', 'address', 'dirección', '', '');
  need(fields.place !== null, fields.neighborhood ? 'neighborhood_unknown' : 'neighborhood', 'barrio', fields.neighborhood,
    'no está en la lista de la web');
  need(fields.availability !== null, 'availability', 'disponibilidad', fields.availabilityText, 'Disponible, Reservado o Vendido');
  need(fits('price', fields.price), 'price', 'precio', fields.price, hintFor(fields.price));
  need(fits('area', fields.area), 'area', 'metros', fields.area, hintFor(fields.area));
  need(fits('rooms', fields.rooms), 'rooms', 'habitaciones', fields.rooms, hintFor(fields.rooms));
  need(fits('bathrooms', fields.bathrooms), 'bathrooms', 'baños', fields.bathrooms, hintFor(fields.bathrooms));
  const energyGiven = [fields.energyRating, fields.energyConsumption, fields.energyEmissions].some((value) => text(value) !== '');
  if (!covered.energy || energyGiven) {
    need(ENERGY_RATINGS.includes(fields.energyRating), 'energy_rating', 'calificación energética', fields.energyRating, 'una letra de la A a la G');
    need(fits('energyConsumption', fields.energyConsumption), 'energy_consumption', 'consumo', fields.energyConsumption, hintFor(fields.energyConsumption));
    need(fits('energyEmissions', fields.energyEmissions), 'energy_emissions', 'emisiones', fields.energyEmissions, hintFor(fields.energyEmissions));
  }

  const certificate = fields.certificateId ? drive.certificate : 'missing';
  need(certificate === 'ok', certificate === 'no_access' ? 'certificate_no_access' : 'certificate', 'certificado', fields.certificate,
    certificate === 'no_access' ? 'la web no puede abrirlo: compártelo con su cuenta' : 'pega el enlace del archivo de Drive');

  if (!covered.photos) {
    const folder = fields.photosFolderId ? drive.photosFolder : 'missing';
    need(folder === 'ok', folder === 'no_access' ? 'photos_folder_no_access' : 'photos_folder', 'carpeta de fotos', fields.photosFolder,
      folder === 'no_access' ? 'la web no puede abrirla: compártela con su cuenta' : 'pega el enlace de la carpeta de Drive');
    if (folder === 'ok') need(drive.imageCount >= MIN_PHOTOS, 'photos', `fotos (${drive.imageCount} de ${MIN_PHOTOS})`, '', '');
  }
  need(linkUuid(fields.link) !== null || finalUrlIdentity(fields.finalUrl) !== null, 'listing_id', 'Link Actempus',
    fields.link, 'copia el enlace completo de la ficha');

  return { missing };
}

export function describeMissing(missing: Missing[]): string {
  const list = (items: Missing[]) => items.map(({ label }) => label).join(', ');
  const [review, blank] = [missing.filter((item) => item.review), missing.filter((item) => !item.review)];
  return [blank.length ? `Falta: ${list(blank)}.` : '', review.length ? `Revisa: ${list(review)}.` : ''].filter(Boolean).join(' ');
}

/** Every answer starts with one of a few words, so the Sheet can colour it. */
export function statusText(checked: boolean, missing: Missing[]): string {
  if (checked) return missing.length ? `Conflicto: no sale en la web. ${describeMissing(missing)}` : 'Lista. Saldrá en la próxima actualización.';
  return missing.length ? `Sin publicar. ${describeMissing(missing)}` : 'Lista. Marca «Publicar en web» para que salga.';
}

export function columnLetter(index: number): string {
  let n = index + 1;
  let letters = '';
  while (n > 0) {
    const rest = (n - 1) % 26;
    letters = String.fromCharCode(65 + rest) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}
