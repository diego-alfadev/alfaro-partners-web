import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';

/** IONOS gives the site 50 MB; the deploy stops at 45 MiB to keep room for the upload itself. */
export const LIMIT_BYTES = 45 * 1024 * 1024;
const TOP = 5;

export interface SizeResult {
  dir: string;
  total: number;
  limit: number;
  ok: boolean;
  top: { name: string; bytes: number }[];
}

async function bytesOf(path: string): Promise<number> {
  const stats = await lstat(path);
  if (stats.isFile()) return stats.size;
  if (!stats.isDirectory()) return 0;
  let sum = 0;
  for (const name of await readdir(path)) sum += await bytesOf(join(path, name));
  return sum;
}

export async function checkSize(dir: string, limit = LIMIT_BYTES): Promise<SizeResult> {
  const entries = await Promise.all((await readdir(dir)).map(async (name) => ({ name, bytes: await bytesOf(join(dir, name)) })));
  const total = entries.reduce((sum, entry) => sum + entry.bytes, 0);
  const top = entries.filter((entry) => entry.bytes > 0).sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name)).slice(0, TOP);
  return { dir, total, limit, ok: total <= limit, top };
}

const mib = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(2)} MiB`;

export function report(result: SizeResult): string[] {
  const lines = [
    `${result.ok ? 'OK' : 'FAIL'}: ${result.dir} is ${mib(result.total)} (${result.total} bytes), limit ${mib(result.limit)}`,
    ...result.top.map(({ name, bytes }) => `  ${mib(bytes).padStart(11)}  ${name}`),
  ];
  if (!result.ok) lines.push(`The build is ${mib(result.total - result.limit)} over the limit; nothing should be uploaded.`);
  return lines;
}

async function main(args: string[]): Promise<number> {
  const dir = args[0] ?? 'dist';
  if (args.length > 1) {
    console.error('Usage: bun scripts/size-guard.ts [build folder, default dist]');
    return 1;
  }
  try {
    if (!(await lstat(dir)).isDirectory()) throw new Error();
  } catch {
    console.error(`${dir} is not a folder; build first.`);
    return 1;
  }
  const result = await checkSize(dir);
  for (const line of report(result)) (result.ok ? console.log : console.error)(line);
  return result.ok ? 0 : 1;
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2));
}
