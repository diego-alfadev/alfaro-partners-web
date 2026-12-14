import { test } from 'node:test';
import assert from 'node:assert/strict';
import { liveSite } from './live-site';

async function answering(answers: (Response | Error)[], body: () => Promise<void>) {
  const { fetch, setTimeout } = globalThis;
  const waits: number[] = [];
  globalThis.fetch = (async () => {
    const answer = answers.shift()!;
    if (answer instanceof Error) throw answer;
    return answer;
  }) as unknown as typeof fetch;
  globalThis.setTimeout = ((done: () => void, ms: number) => { waits.push(ms); done(); }) as unknown as typeof setTimeout;
  try {
    await body();
  } finally {
    globalThis.fetch = fetch;
    globalThis.setTimeout = setTimeout;
  }
  return waits;
}

test('a passing server or network error is asked again; a missing record is an answer, not an error', async () => {
  const waits = await answering([new Response('', { status: 502 }), new Error('reset'), Response.json({ version: 1 }), new Response('', { status: 404 })], async () => {
    assert.deepEqual(await liveSite.catalogue(), { version: 1 });
    assert.equal(await liveSite.catalogue(), null);
  });
  assert.equal(waits.length, 2);
});

test('an outage still stops the run: it is never taken for a missing record', async () => {
  const outage = () => Array.from({ length: 4 }, () => new Response('', { status: 503 }));
  await answering([...outage(), ...outage()], async () => {
    await assert.rejects(liveSite.catalogue(), /503/);
    await assert.rejects(liveSite.file('/x.webp'), /503/);
  });
});
