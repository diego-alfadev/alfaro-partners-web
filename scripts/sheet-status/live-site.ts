import { HttpError, NetworkError } from './google';
import { SITE } from './plan';

/** What visitors get today. It is the only memory between runs: no state is kept anywhere else. */
export interface LiveSite {
  /** Null when the site does not say what it publishes, which is only expected before the first office run. */
  catalogue(): Promise<unknown>;
  /** Null when the file is gone; anything else that is not the file stops the run. */
  file(path: string): Promise<Uint8Array | null>;
}

/** IONOS answers some requests with a passing 5xx, so a failed read is asked again before it stops the run. */
const WAITS = [2_000, 10_000, 30_000];

async function get(path: string, waits = WAITS): Promise<Response> {
  const [wait, ...rest] = waits;
  try {
    const response = await fetch(SITE + path, { redirect: 'error', cache: 'no-store', headers: { 'cache-control': 'no-cache' }, signal: AbortSignal.timeout(45_000) });
    if (response.status < 500 || wait === undefined) return response;
  } catch (error) {
    if (wait === undefined) throw new NetworkError('live site read', (error as { name?: string })?.name === 'TimeoutError');
  }
  await new Promise((resolve) => setTimeout(resolve, wait));
  return get(path, rest);
}

export const liveSite: LiveSite = {
  async catalogue() {
    const response = await get('/inmuebles/publicadas.json');
    if (response.status === 404) return null;
    if (response.status !== 200) throw new HttpError('live site read', response.status, '');
    return response.json();
  },
  async file(path) {
    const response = await get(path);
    if (response.status === 404) return null;
    if (response.status !== 200) throw new HttpError('live site read', response.status, '');
    return new Uint8Array(await response.arrayBuffer());
  },
};
