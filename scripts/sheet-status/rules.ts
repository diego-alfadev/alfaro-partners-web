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
} as const;

export type HeaderKey = keyof typeof HEADERS;
export type HeaderMap = Record<HeaderKey, number>;

export const MIN_PHOTOS = 5;
export const ENERGY_RATINGS = ['A', 'B', 'C', 'D', 'E', 'F', 'G'];

export type Access = 'ok' | 'missing' | 'no_access';
export interface DriveFacts {
  certificate: Access;
  photosFolder: Access;
  imageCount: number;
}

export interface RowFields {
  address: string;
  neighborhood: string;
  price: unknown;
  area: unknown;
  rooms: unknown;
  bathrooms: unknown;
  link: string;
  checked: boolean;
  energyRating: string;
  energyConsumption: unknown;
  energyEmissions: unknown;
  certificateId: string | null;
  photosFolderId: string | null;
  status: string;
}

export interface Missing {
  code: string;
  label: string;
}

export class HeaderError extends Error {}

const normalize = (value: unknown) => (typeof value === 'string' ? value.normalize('NFC').trim() : '');

export function buildHeaderMap(headerRow: unknown[]): HeaderMap {
  const positions = new Map<string, number[]>();
  headerRow.forEach((cell, index) => {
    const name = normalize(cell);
    if (name) positions.set(name, [...(positions.get(name) ?? []), index]);
  });
  const map = {} as HeaderMap;
  const problems: string[] = [];
  for (const [key, header] of Object.entries(HEADERS) as [HeaderKey, string][]) {
    const found = positions.get(header.normalize('NFC')) ?? [];
    if (found.length === 0) problems.push(`missing header "${header}"`);
    else if (found.length > 1) problems.push(`duplicated header "${header}"`);
    else map[key] = found[0]!;
  }
  if (problems.length) throw new HeaderError(`Sheet header contract broken: ${problems.join('; ')}`);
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

export function readRow(cells: unknown[], map: HeaderMap): RowFields {
  const at = (key: HeaderKey) => cells[map[key]];
  return {
    address: text(at('address')),
    neighborhood: text(at('neighborhood')),
    price: at('price'),
    area: at('area'),
    rooms: at('rooms'),
    bathrooms: at('bathrooms'),
    link: text(at('link')),
    checked: at('publish') === true,
    energyRating: text(at('energyRating')).toUpperCase(),
    energyConsumption: at('energyConsumption'),
    energyEmissions: at('energyEmissions'),
    certificateId: parseDriveId(at('certificate'), 'file'),
    photosFolderId: parseDriveId(at('photosFolder'), 'folder'),
    status: text(at('status')),
  };
}

const atLeast = (value: unknown, min: number, strict = false) =>
  typeof value === 'number' && Number.isFinite(value) && (strict ? value > min : value >= min);

export function evaluateRow(fields: RowFields, drive: DriveFacts): { missing: Missing[] } {
  const missing: Missing[] = [];
  const need = (ok: boolean, code: string, label: string) => {
    if (!ok) missing.push({ code, label });
  };
  need(fields.address !== '', 'address', 'dirección');
  need(fields.neighborhood !== '', 'neighborhood', 'barrio');
  need(atLeast(fields.price, 0, true), 'price', 'precio');
  need(atLeast(fields.area, 0, true), 'area', 'metros');
  need(atLeast(fields.rooms, 0), 'rooms', 'habitaciones');
  need(atLeast(fields.bathrooms, 1), 'bathrooms', 'baños');
  need(ENERGY_RATINGS.includes(fields.energyRating), 'energy_rating', 'calificación energética');
  need(atLeast(fields.energyConsumption, 0), 'energy_consumption', 'consumo');
  need(atLeast(fields.energyEmissions, 0), 'energy_emissions', 'emisiones');

  const certificate = fields.certificateId ? drive.certificate : 'missing';
  need(certificate !== 'missing', 'certificate', 'certificado');
  need(certificate !== 'no_access', 'certificate_no_access', 'certificado sin acceso');

  const folder = fields.photosFolderId ? drive.photosFolder : 'missing';
  need(folder !== 'missing', 'photos_folder', 'carpeta de fotos');
  need(folder !== 'no_access', 'photos_folder_no_access', 'carpeta de fotos sin acceso');
  if (folder === 'ok') need(drive.imageCount >= MIN_PHOTOS, 'photos', `fotos (${drive.imageCount} de ${MIN_PHOTOS})`);

  return { missing };
}

export function statusText(checked: boolean, labels: string[]): string {
  const list = labels.join(', ');
  if (checked) {
    return labels.length
      ? `No puede salir en la web: falta ${list}.`
      : 'Lista para publicar. La publicación automática aún no está activa.';
  }
  return labels.length ? `Para publicar falta: ${list}.` : 'Lista. Marca «Publicar en web» para que salga.';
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
