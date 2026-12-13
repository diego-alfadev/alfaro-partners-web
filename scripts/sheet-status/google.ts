import { createSign } from 'node:crypto';
import { readFileSync } from 'node:fs';

export const TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const SCOPES = 'https://www.googleapis.com/auth/spreadsheets https://www.googleapis.com/auth/drive.readonly';
const SHEETS_URL = 'https://sheets.googleapis.com/v4/spreadsheets';
const DRIVE_URL = 'https://www.googleapis.com/drive/v3/files';
const TIMEOUT_MS = 30_000;
// A 50 MB photo at ~1 MB/s still fits; anything slower is treated as a network failure.
const DOWNLOAD_TIMEOUT_MS = 120_000;
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const FILE_DENIED = new Set(['forbidden', 'insufficientFilePermissions', 'domainPolicy', 'appNotAuthorizedToFile']);
const IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif']);

export class ConfigError extends Error {}

export class HttpError extends Error {
  constructor(readonly operation: string, readonly status: number, readonly reason: string) {
    super(`${operation} failed with HTTP ${status}${reason ? ` (${reason})` : ''}`);
  }
}

export class FileUnavailableError extends Error {
  constructor(readonly operation: string, readonly status: number, readonly reason: string) {
    super(`${operation} failed with HTTP ${status}${reason ? ` (${reason})` : ''}`);
  }
}

export class NetworkError extends Error {
  constructor(readonly operation: string, readonly timedOut: boolean) {
    super(`${operation} failed: ${timedOut ? 'timeout' : 'network error'}`);
  }
}

export interface DriveImage {
  id: string;
  name: string;
  mimeType: string;
  md5Checksum?: string;
  size?: number;
}

export interface SheetLayout {
  properties: { sheetId: number; title: string; hidden?: boolean; gridProperties?: { rowCount?: number; columnCount?: number } };
  conditionalFormats?: { ranges?: { startColumnIndex?: number; endColumnIndex?: number }[] }[];
  protectedRanges?: { description?: string }[];
}

export interface ServiceAccount {
  client_email: string;
  private_key: string;
}

export interface Config {
  account: ServiceAccount;
  sheetId: string;
}

type Env = Record<string, string | undefined>;

export function loadConfig(env: Env): Config {
  const sheetId = env.AP_SHEET_ID?.trim();
  if (!sheetId) throw new ConfigError('AP_SHEET_ID is not set.');
  const inline = env.GOOGLE_SERVICE_ACCOUNT_JSON?.trim();
  const file = env.GOOGLE_SERVICE_ACCOUNT_FILE?.trim();
  let raw: string;
  if (inline) raw = inline;
  else if (file) {
    try {
      raw = readFileSync(file, 'utf8');
    } catch {
      throw new ConfigError('GOOGLE_SERVICE_ACCOUNT_FILE could not be read.');
    }
  } else throw new ConfigError('Set GOOGLE_SERVICE_ACCOUNT_JSON or GOOGLE_SERVICE_ACCOUNT_FILE.');
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ConfigError('Service account key is not valid JSON.');
  }
  const { client_email, private_key } = (parsed ?? {}) as Partial<ServiceAccount>;
  if (typeof client_email !== 'string' || !client_email || typeof private_key !== 'string' || !private_key.includes('PRIVATE KEY')) {
    throw new ConfigError('Service account key lacks client_email or private_key.');
  }
  return { account: { client_email, private_key }, sheetId };
}

const b64url = (value: string | Buffer) => Buffer.from(value).toString('base64url');

export function buildJwt(account: ServiceAccount, nowSeconds: number): string {
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const payload = b64url(JSON.stringify({
    iss: account.client_email,
    scope: SCOPES,
    aud: TOKEN_URL,
    iat: nowSeconds,
    exp: nowSeconds + 3600,
  }));
  const signer = createSign('RSA-SHA256');
  signer.update(`${header}.${payload}`);
  return `${header}.${payload}.${signer.sign(account.private_key).toString('base64url')}`;
}

const networkError = (operation: string, error: unknown) => {
  const name = (error as { name?: string })?.name;
  return new NetworkError(operation, name === 'TimeoutError' || name === 'AbortError');
};

async function call(operation: string, url: string, init: RequestInit = {}, timeoutMs = TIMEOUT_MS): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    throw networkError(operation, error);
  }
}

async function errorReason(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { error?: { status?: unknown; errors?: { reason?: unknown }[] } };
    const reason = body.error?.errors?.[0]?.reason ?? body.error?.status;
    return typeof reason === 'string' && /^[A-Za-z_]+$/.test(reason) ? reason : '';
  } catch {
    return '';
  }
}

async function json<T>(operation: string, response: Response): Promise<T> {
  if (!response.ok) throw new HttpError(operation, response.status, await errorReason(response));
  return (await response.json()) as T;
}

export async function getAccessToken(account: ServiceAccount): Promise<string> {
  let assertion: string;
  try {
    assertion = buildJwt(account, Math.floor(Date.now() / 1000));
  } catch {
    throw new ConfigError('Service account private_key could not sign the token request.');
  }
  const response = await call('token exchange', TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
  });
  const { access_token } = await json<{ access_token?: string }>('token exchange', response);
  if (!access_token) throw new HttpError('token exchange', response.status, 'no_token');
  return access_token;
}

export class Google {
  constructor(private readonly token: string, private readonly sheetId: string) {}

  private headers() {
    return { authorization: `Bearer ${this.token}` };
  }

  async batchGet(ranges: string[]): Promise<unknown[][][]> {
    const params = new URLSearchParams({ valueRenderOption: 'UNFORMATTED_VALUE', majorDimension: 'ROWS' });
    for (const range of ranges) params.append('ranges', range);
    const url = `${SHEETS_URL}/${encodeURIComponent(this.sheetId)}/values:batchGet?${params}`;
    const body = await json<{ valueRanges?: { values?: unknown[][] }[] }>(
      'sheet read',
      await call('sheet read', url, { headers: this.headers() }),
    );
    return ranges.map((_, i) => body.valueRanges?.[i]?.values ?? []);
  }

  async batchUpdate(data: { range: string; values: string[][] }[]): Promise<number> {
    const url = `${SHEETS_URL}/${encodeURIComponent(this.sheetId)}/values:batchUpdate`;
    const response = await call('sheet write', url, {
      method: 'POST',
      headers: { ...this.headers(), 'content-type': 'application/json' },
      body: JSON.stringify({ valueInputOption: 'RAW', data }),
    });
    const body = await json<{ totalUpdatedCells?: number }>('sheet write', response);
    return body.totalUpdatedCells ?? 0;
  }

  /** Layout only: tabs, sizes and formats, never cell contents. */
  async layout(): Promise<SheetLayout[]> {
    const fields = 'sheets(properties(sheetId,title,hidden,gridProperties),conditionalFormats(ranges),protectedRanges(description))';
    const url = `${SHEETS_URL}/${encodeURIComponent(this.sheetId)}?${new URLSearchParams({ fields })}`;
    return (await json<{ sheets?: SheetLayout[] }>('sheet layout read', await call('sheet layout read', url, { headers: this.headers() }))).sheets ?? [];
  }

  /** All or nothing: Google applies the whole list or rejects it. */
  async changeLayout(requests: unknown[]): Promise<void> {
    const url = `${SHEETS_URL}/${encodeURIComponent(this.sheetId)}:batchUpdate`;
    await json('sheet layout write', await call('sheet layout write', url, {
      method: 'POST', headers: { ...this.headers(), 'content-type': 'application/json' }, body: JSON.stringify({ requests }),
    }));
  }

  async fileAccess(id: string, expect: 'file' | 'folder'): Promise<'ok' | 'missing' | 'no_access'> {
    const params = new URLSearchParams({ fields: 'id,mimeType,trashed', supportsAllDrives: 'true' });
    const response = await call('drive lookup', `${DRIVE_URL}/${encodeURIComponent(id)}?${params}`, { headers: this.headers() });
    if (response.status === 404) return 'no_access';
    if (response.status === 403) {
      const reason = await errorReason(response);
      if (FILE_DENIED.has(reason)) return 'no_access';
      throw new HttpError('drive lookup', 403, reason);
    }
    const file = await json<{ mimeType?: string; trashed?: boolean }>('drive lookup', response);
    if (file.trashed) return 'missing';
    const isFolder = file.mimeType === FOLDER_MIME;
    return isFolder === (expect === 'folder') ? 'ok' : 'missing';
  }

  async listImages(folderId: string): Promise<DriveImage[]> {
    const images: DriveImage[] = [];
    let pageToken = '';
    do {
      const params = new URLSearchParams({
        q: `'${folderId}' in parents and trashed=false`,
        fields: 'nextPageToken,files(id,name,mimeType,md5Checksum,size)',
        pageSize: '1000',
        supportsAllDrives: 'true',
        includeItemsFromAllDrives: 'true',
      });
      if (pageToken) params.set('pageToken', pageToken);
      const page = await json<{ nextPageToken?: string; files?: Partial<Record<keyof DriveImage, string>>[] }>(
        'drive listing',
        await call('drive listing', `${DRIVE_URL}?${params}`, { headers: this.headers() }),
      );
      for (const file of page.files ?? []) {
        if (!file.id || !IMAGE_MIMES.has(file.mimeType ?? '')) continue;
        const image: DriveImage = { id: file.id, name: file.name ?? '', mimeType: file.mimeType! };
        if (file.md5Checksum) image.md5Checksum = file.md5Checksum;
        const size = Number(file.size);
        if (file.size !== undefined && Number.isFinite(size)) image.size = size;
        images.push(image);
      }
      pageToken = page.nextPageToken ?? '';
    } while (pageToken);
    return images;
  }

  async countImages(folderId: string): Promise<number> {
    return (await this.listImages(folderId)).length;
  }

  async download(fileId: string): Promise<Uint8Array> {
    const operation = 'drive download';
    const params = new URLSearchParams({ alt: 'media', supportsAllDrives: 'true' });
    const response = await call(
      operation,
      `${DRIVE_URL}/${encodeURIComponent(fileId)}?${params}`,
      { headers: this.headers() },
      DOWNLOAD_TIMEOUT_MS,
    );
    if (response.status === 404) throw new FileUnavailableError(operation, 404, await errorReason(response));
    if (response.status === 403) {
      const reason = await errorReason(response);
      if (FILE_DENIED.has(reason)) throw new FileUnavailableError(operation, 403, reason);
      throw new HttpError(operation, 403, reason);
    }
    if (!response.ok) throw new HttpError(operation, response.status, await errorReason(response));
    try {
      return new Uint8Array(await response.arrayBuffer());
    } catch (error) {
      throw networkError(operation, error);
    }
  }
}
