import { mkdir, readdir, realpath, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import sharp, { type Sharp } from 'sharp';
import {
  ConfigError,
  FileUnavailableError,
  Google,
  HttpError,
  NetworkError,
  getAccessToken,
  loadConfig,
  type DriveImage,
} from './google';
import { parseDriveId } from './rules';

export const MAX_PHOTOS = 15;
export const MAX_SOURCE_BYTES = 50 * 1024 * 1024;
export const LONG_SIDE = { large: 1800, compact: 800 } as const;
const WEBP = { quality: 72, effort: 6 } as const;
const HEIC_MIMES = new Set(['image/heic', 'image/heif']);
const LETTERS = 'abcdefghijklmno';

export type SkipReason = 'no_access' | 'decode_failed' | 'too_large';
export type Variant = keyof typeof LONG_SIDE;

export interface PhotoSource {
  listImages(folderId: string): Promise<DriveImage[]>;
  download(fileId: string): Promise<Uint8Array>;
}

export interface CoverChoice {
  principal: boolean;
  position: number;
}

export interface Selection {
  listed: number;
  cover: CoverChoice | null;
  coverId: string | null;
  queue: DriveImage[];
  tooLarge: DriveImage[];
}

export interface Encoded {
  data: Buffer;
  width: number;
  height: number;
  bytes: number;
}

export interface VariantFile {
  file: string;
  width: number;
  height: number;
  bytes: number;
}

export interface ManifestEntry {
  order: number;
  name: string;
  cover: boolean;
  source: { id: string; md5Checksum?: string };
  large: VariantFile;
  compact: VariantFile;
}

export interface PhotoResult {
  listed: number;
  considered: number;
  cover: CoverChoice | null;
  coverProduced: boolean;
  produced: number;
  skipped: Record<SkipReason, number>;
  photos: ManifestEntry[];
}

const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'accent' });
const displayName = (file: DriveImage) => file.name.trim();
const isPrincipal = (file: DriveImage) => displayName(file).toLowerCase().startsWith('principal');

export function compareImages(a: DriveImage, b: DriveImage): number {
  return collator.compare(displayName(a), displayName(b)) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

export function selectPhotos(files: DriveImage[]): Selection {
  const ordered = [...files].sort(compareImages);
  if (ordered.length === 0) return { listed: 0, cover: null, coverId: null, queue: [], tooLarge: [] };
  const principalAt = ordered.findIndex(isPrincipal);
  const coverAt = principalAt >= 0 ? principalAt : 0;
  const coverFile = ordered[coverAt]!;
  const capped = [coverFile, ...ordered.filter((_, i) => i !== coverAt)].slice(0, MAX_PHOTOS);
  const tooLarge = capped.filter((file) => (file.size ?? 0) > MAX_SOURCE_BYTES);
  return {
    listed: ordered.length,
    cover: { principal: principalAt >= 0, position: coverAt + 1 },
    coverId: coverFile.id,
    queue: capped.filter((file) => !tooLarge.includes(file)),
    tooLarge,
  };
}

export function photoName(index: number): string {
  const letter = LETTERS[index];
  if (!Number.isInteger(index) || !letter) throw new RangeError(`No photo name for position ${index + 1}`);
  return `foto-${letter}`;
}

type HeicDecode = (input: { buffer: Uint8Array }) => Promise<{ width: number; height: number; data: Uint8ClampedArray }>;
let heicDecode: HeicDecode | undefined;

async function open(bytes: Uint8Array, mimeType: string): Promise<Sharp> {
  if (!HEIC_MIMES.has(mimeType)) return sharp(bytes);
  heicDecode ??= createRequire(import.meta.url)('heic-decode') as HeicDecode;
  const { width, height, data } = await heicDecode({ buffer: bytes });
  // heic-decode always returns RGBA; camera HEICs are opaque, so drop the channel to keep alpha out of the WebP.
  return sharp(Buffer.from(data.buffer, data.byteOffset, data.byteLength), { raw: { width, height, channels: 4 } }).removeAlpha();
}

export async function transformImage(bytes: Uint8Array, mimeType: string): Promise<Record<Variant, Encoded>> {
  const base = (await open(bytes, mimeType)).autoOrient();
  const encode = async (side: number): Promise<Encoded> => {
    const { data, info } = await base
      .clone()
      .resize({ width: side, height: side, fit: 'inside', withoutEnlargement: true })
      .toColourspace('srgb')
      .webp(WEBP)
      .toBuffer({ resolveWithObject: true });
    return { data, width: info.width, height: info.height, bytes: data.length };
  };
  return { large: await encode(LONG_SIDE.large), compact: await encode(LONG_SIDE.compact) };
}

async function save(outDir: string, name: string, variant: Variant, encoded: Encoded): Promise<VariantFile> {
  const file = `${name}-${variant}.webp`;
  await writeFile(join(outDir, file), encoded.data, { flag: 'wx' });
  return { file, width: encoded.width, height: encoded.height, bytes: encoded.bytes };
}

export async function producePhotos(source: PhotoSource, folderId: string, outDir: string): Promise<PhotoResult> {
  const selection = selectPhotos(await source.listImages(folderId));
  const skipped: Record<SkipReason, number> = { no_access: 0, decode_failed: 0, too_large: selection.tooLarge.length };
  const photos: ManifestEntry[] = [];
  for (const file of selection.queue) {
    let bytes: Uint8Array;
    try {
      bytes = await source.download(file.id);
    } catch (error) {
      if (!(error instanceof FileUnavailableError)) throw error;
      skipped.no_access++;
      continue;
    }
    if (bytes.length > MAX_SOURCE_BYTES) {
      skipped.too_large++;
      continue;
    }
    let variants: Record<Variant, Encoded>;
    try {
      variants = await transformImage(bytes, file.mimeType);
    } catch {
      skipped.decode_failed++;
      continue;
    }
    const name = photoName(photos.length);
    photos.push({
      order: photos.length + 1,
      name,
      cover: photos.length === 0,
      source: file.md5Checksum ? { id: file.id, md5Checksum: file.md5Checksum } : { id: file.id },
      large: await save(outDir, name, 'large', variants.large),
      compact: await save(outDir, name, 'compact', variants.compact),
    });
  }
  return {
    listed: selection.listed,
    considered: selection.queue.length + selection.tooLarge.length,
    cover: selection.cover,
    coverProduced: photos.length > 0 && photos[0]!.source.id === selection.coverId,
    produced: photos.length,
    skipped,
    photos,
  };
}

const USAGE = 'Usage: bun scripts/sheet-status/photos.ts --folder <Drive folder id or link> --out <dir>';
const REPO_ROOT = resolve(import.meta.dirname, '..', '..');

function parseArgs(args: string[]): { folder: string; out: string } {
  const values = new Map<string, string>();
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i]!;
    const value = args[i + 1];
    if ((flag !== '--folder' && flag !== '--out') || values.has(flag) || !value || value.startsWith('--')) {
      throw new ConfigError(USAGE);
    }
    values.set(flag, value);
  }
  const folder = values.get('--folder');
  const out = values.get('--out');
  if (!folder || !out) throw new ConfigError(USAGE);
  return { folder, out };
}

export async function resolveReal(path: string): Promise<string> {
  const missing: string[] = [];
  let current = resolve(path);
  for (;;) {
    try {
      return join(await realpath(current), ...missing.reverse());
    } catch {
      const parent = dirname(current);
      if (parent === current) return resolve(path);
      missing.push(basename(current));
      current = parent;
    }
  }
}

export const isInside = (parent: string, child: string) => {
  const rel = relative(parent, child);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
};

async function prepareOut(out: string): Promise<string> {
  const target = await resolveReal(out);
  if (isInside(await resolveReal(join(REPO_ROOT, 'src', 'assets')), target)) {
    throw new ConfigError('--out must not be inside src/assets (scripts/optimize_media.py would adopt the files).');
  }
  let entries: string[];
  try {
    await mkdir(target, { recursive: true });
    entries = await readdir(target);
  } catch {
    throw new ConfigError('--out could not be created or read as a directory.');
  }
  if (entries.length > 0) throw new ConfigError('--out must be empty or not exist yet.');
  return target;
}

const kb = (bytes: number) => `${(bytes / 1024).toFixed(1)} KB`;
const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(2)} MB`;

function report(result: PhotoResult): void {
  const { no_access, decode_failed, too_large } = result.skipped;
  console.log(
    `listed=${result.listed} considered=${result.considered} produced=${result.produced} `
      + `skipped: no_access=${no_access} decode_failed=${decode_failed} too_large=${too_large}`,
  );
  if (!result.cover) console.log('cover: none (no images in the folder)');
  else {
    const origin = result.cover.principal ? '"principal" file' : 'no "principal" file, first by name';
    console.log(`cover: ${origin}, position ${result.cover.position} of ${result.listed} by name`);
    if (!result.coverProduced && result.produced > 0) console.log('cover file was skipped; foto-a is the next photo in order');
  }
  for (const photo of result.photos) {
    const { large, compact } = photo;
    console.log(`${photo.name}: large ${large.width}x${large.height} ${kb(large.bytes)}, compact ${compact.width}x${compact.height} ${kb(compact.bytes)}`);
  }
  const large = result.photos.reduce((sum, p) => sum + p.large.bytes, 0);
  const compact = result.photos.reduce((sum, p) => sum + p.compact.bytes, 0);
  console.log(`total: large ${mb(large)}, compact ${mb(compact)}, all ${mb(large + compact)}`);
}

async function main(args: string[]): Promise<void> {
  const { folder, out } = parseArgs(args);
  const folderId = parseDriveId(folder, 'folder');
  if (!folderId) throw new ConfigError('--folder is not a Drive folder id or link.');
  const config = loadConfig(process.env);
  const outDir = await prepareOut(out);
  const google = new Google(await getAccessToken(config.account), config.sheetId);
  report(await producePhotos(google, folderId, outDir));
}

if (import.meta.main) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    const known = error instanceof ConfigError || error instanceof HttpError || error instanceof NetworkError;
    const name = error instanceof Error ? error.name : 'unknown';
    console.error(known ? (error as Error).message : `Unexpected ${name}; details withheld because logs are public.`);
    process.exitCode = 1;
  });
}
