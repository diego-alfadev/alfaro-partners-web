import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createVerify, generateKeyPairSync } from 'node:crypto';
import { buildJwt, loadConfig, ConfigError, FileUnavailableError, Google, HttpError, NetworkError, SCOPES, TOKEN_URL } from './google';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const account = { client_email: 'robot@example-project.iam.gserviceaccount.com', private_key: pem };

const decode = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));

test('JWT carries the service-account claims and a valid RS256 signature', () => {
  const jwt = buildJwt(account, 1_700_000_000);
  const [header, payload, signature] = jwt.split('.');
  assert.deepEqual(decode(header!), { alg: 'RS256', typ: 'JWT' });
  assert.deepEqual(decode(payload!), {
    iss: account.client_email,
    scope: SCOPES,
    aud: TOKEN_URL,
    iat: 1_700_000_000,
    exp: 1_700_003_600,
  });
  const verifier = createVerify('RSA-SHA256');
  verifier.update(`${header}.${payload}`);
  assert.equal(verifier.verify(publicKey, Buffer.from(signature!, 'base64url')), true);
});

test('config fails closed without a sheet id or credentials', () => {
  const json = JSON.stringify(account);
  assert.throws(() => loadConfig({ GOOGLE_SERVICE_ACCOUNT_JSON: json, AP_SHEET_ID: '  ' }), ConfigError);
  assert.throws(() => loadConfig({ AP_SHEET_ID: 'sheet-id-example' }), ConfigError);
  assert.throws(() => loadConfig({ GOOGLE_SERVICE_ACCOUNT_JSON: '', GOOGLE_SERVICE_ACCOUNT_FILE: '', AP_SHEET_ID: 'x' }), ConfigError);
});

test('config errors never echo the credential contents', () => {
  const secret = '{"client_email": "leak-me@example.test", "private_key": ';
  try {
    loadConfig({ GOOGLE_SERVICE_ACCOUNT_JSON: secret, AP_SHEET_ID: 'sheet-id-example' });
    assert.fail('expected ConfigError');
  } catch (error) {
    assert.ok(error instanceof ConfigError);
    assert.doesNotMatch(error.message, /leak-me|private_key|sheet-id-example/);
  }
  assert.throws(
    () => loadConfig({ GOOGLE_SERVICE_ACCOUNT_JSON: JSON.stringify({ client_email: 'a@b.test' }), AP_SHEET_ID: 'x' }),
    ConfigError,
  );
});

test('config accepts the key JSON from the environment', () => {
  const config = loadConfig({ GOOGLE_SERVICE_ACCOUNT_JSON: JSON.stringify(account), AP_SHEET_ID: ' sheet-id-example ' });
  assert.equal(config.sheetId, 'sheet-id-example');
  assert.equal(config.account.client_email, account.client_email);
});

type Handler = (url: URL, init: RequestInit | undefined) => Response | Promise<Response>;

async function withFetch<T>(handler: Handler, run: () => Promise<T>): Promise<T> {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) =>
    handler(new URL(input instanceof Request ? input.url : String(input)), init)) as unknown as typeof fetch;
  try {
    return await run();
  } finally {
    globalThis.fetch = original;
  }
}

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const driveError = (status: number, reason: string) => jsonResponse({ error: { code: status, errors: [{ reason }] } }, status);

const FOLDER = 'folder-id-for-tests-0123456789';

function listingPages(): Handler {
  return (url) => {
    const token = url.searchParams.get('pageToken');
    if (!token) {
      return jsonResponse({
        nextPageToken: 'page-2',
        files: [
          { id: 'b', name: 'IMG_2.jpg', mimeType: 'image/jpeg', md5Checksum: 'md5-b', size: '1024' },
          { id: 'sub', name: 'Subcarpeta', mimeType: 'application/vnd.google-apps.folder' },
          { id: 'pdf', name: 'plano.pdf', mimeType: 'application/pdf', size: '99' },
        ],
      });
    }
    assert.equal(token, 'page-2');
    return jsonResponse({
      files: [
        { id: 'h', name: 'principal.HEIC', mimeType: 'image/heic', size: '2048' },
        { id: 'w', name: 'salon.webp', mimeType: 'image/webp' },
        { id: 'gif', name: 'anim.gif', mimeType: 'image/gif', size: '5' },
      ],
    });
  };
}

test('listImages pages through direct children and keeps only supported images', async () => {
  const seen: URL[] = [];
  const handler = listingPages();
  const images = await withFetch((url, init) => {
    seen.push(url);
    assert.equal((init?.headers as Record<string, string>).authorization, 'Bearer test-token');
    return handler(url, init);
  }, () => new Google('test-token', '').listImages(FOLDER));
  assert.deepEqual(images, [
    { id: 'b', name: 'IMG_2.jpg', mimeType: 'image/jpeg', md5Checksum: 'md5-b', size: 1024 },
    { id: 'h', name: 'principal.HEIC', mimeType: 'image/heic', size: 2048 },
    { id: 'w', name: 'salon.webp', mimeType: 'image/webp' },
  ]);
  assert.equal(seen.length, 2);
  for (const url of seen) {
    assert.equal(url.searchParams.get('q'), `'${FOLDER}' in parents and trashed=false`);
    assert.equal(url.searchParams.get('supportsAllDrives'), 'true');
    assert.equal(url.searchParams.get('includeItemsFromAllDrives'), 'true');
    assert.match(url.searchParams.get('fields') ?? '', /md5Checksum/);
  }
});

test('countImages applies the same rule as listImages', async () => {
  const google = new Google('test-token', '');
  const listed = await withFetch(listingPages(), () => google.listImages(FOLDER));
  const counted = await withFetch(listingPages(), () => google.countImages(FOLDER));
  assert.equal(counted, listed.length);
  assert.equal(counted, 3);
});

test('download returns the bytes of the media endpoint', async () => {
  let requested: URL | undefined;
  const bytes = await withFetch((url) => {
    requested = url;
    return new Response(new Uint8Array([1, 2, 3]));
  }, () => new Google('test-token', '').download('file-id-0123456789abcdef'));
  assert.deepEqual([...bytes], [1, 2, 3]);
  assert.equal(requested?.pathname, '/drive/v3/files/file-id-0123456789abcdef');
  assert.equal(requested?.searchParams.get('alt'), 'media');
  assert.equal(requested?.searchParams.get('supportsAllDrives'), 'true');
});

test('download treats 404 and per-file 403 as per-file failures', async () => {
  const google = new Google('test-token', '');
  for (const response of [() => driveError(404, 'notFound'), () => driveError(403, 'insufficientFilePermissions'), () => driveError(403, 'forbidden')]) {
    await assert.rejects(withFetch(response, () => google.download('file-id-0123456789abcdef')), FileUnavailableError);
  }
});

test('download aborts on quota, rate limit and server errors', async () => {
  const google = new Google('test-token', '');
  const cases: [number, string][] = [[403, 'rateLimitExceeded'], [403, 'userRateLimitExceeded'], [429, 'rateLimitExceeded'], [500, 'backendError'], [503, '']];
  for (const [status, reason] of cases) {
    await assert.rejects(
      withFetch(() => driveError(status, reason), () => google.download('file-id-0123456789abcdef')),
      (error: unknown) => error instanceof HttpError && !(error instanceof FileUnavailableError) && error.status === status,
    );
  }
});

test('download maps transport failures to NetworkError', async () => {
  await assert.rejects(
    withFetch(() => {
      throw new TypeError('socket hang up');
    }, () => new Google('test-token', '').download('file-id-0123456789abcdef')),
    NetworkError,
  );
});
