import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createVerify, generateKeyPairSync } from 'node:crypto';
import { buildJwt, loadConfig, ConfigError, SCOPES, TOKEN_URL } from './google';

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
