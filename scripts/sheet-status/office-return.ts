import { createHash } from 'node:crypto';
import type { Google } from './google';
import type { CatalogueDiff, RowPlan } from './plan';
import { buildHeaderMap, columnLetter, statusText } from './rules';

const SHEET = "'Hoja 1'";
const fingerprint = (rows: unknown[][]) => createHash('sha256').update(JSON.stringify(rows)).digest('hex');
const notices = {
  capacity: 'No se actualizó la web: se superó el límite de espacio (45 MiB).',
  blocked: 'No se actualizó la web: revisa las fichas que se retirarían.',
};
const ownUrl = 'Revisa «URL FINAL»: déjala vacía o con su dirección original.';
const review = 'La ficha web requiere revisión antes de publicarse.';
type Outcome = 'published' | keyof typeof notices;
type Batch = Parameters<Google['batchUpdate']>[0];

/** In-memory only. Do not retain source rows, addresses or private links in the return plan. */
export interface OfficeReturn {
  fingerprint: string;
  updates: Record<Outcome, Batch>;
}

/** A publishable row keeps its own address: blank until the first publication, fixed afterwards. */
export function hasOwnUrl({ fields, identity }: RowPlan): boolean {
  const expected = `https://alfaropartners.es/inmuebles/${identity!.routeKey}`;
  return ['', expected, `${expected}/`].includes(fields.finalUrl);
}

export function prepareReturn(rows: unknown[][], plans: RowPlan[], diff: CatalogueDiff): OfficeReturn {
  const map = buildHeaderMap(rows[0] ?? []);
  const targets = new Set([...diff.publish, ...diff.keep]);
  const updates: OfficeReturn['updates'] = { published: [], capacity: [], blocked: [] };
  const involved = plans.filter(({ fields, identity }) => fields.checked || fields.finalUrl
    || diff.withdraw.some((item) => item.publicId === identity?.publicId));
  for (const plan of plans) {
    const { row, identity, fields, missing } = plan;
    const cells = rows[row - 1]!;
    const set = (batch: Batch, column: number, value: string) => {
      if (cells[column] === value) return;
      batch.push({ range: `${SHEET}!${columnLetter(column)}${row}`, values: [[value]] });
    };
    const labels = missing.map((item) => item.label);
    if (targets.has(plan) && identity && fields.checked && !missing.length && plan.authored !== 'not_ready') {
      set(updates.published, map.status, 'Publicada en la web.');
      const current = cells[map.finalUrl];
      if (current == null || current === '') {
        set(updates.published, map.finalUrl, `https://alfaropartners.es/inmuebles/${identity.routeKey}/`);
      }
    } else {
      const status = fields.checked && !labels.length ? review : statusText(fields.checked, labels);
      set(updates.published, map.status, status);
    }
    // With most of the inventory unpublished, repeating the stop on every row would hide the one to fix.
    if (involved.length && !involved.includes(plan)) {
      const status = statusText(false, labels);
      set(updates.capacity, map.status, status);
      set(updates.blocked, map.status, status);
      continue;
    }
    let detail = labels.length ? ` Falta: ${labels.join(', ')}.` : '';
    if (!fields.checked) detail += ' «Publicar en web» está desmarcada.';
    if (plan.authored === 'not_ready') detail += ` ${review}`;
    if (targets.has(plan) && !hasOwnUrl(plan)) detail += ` ${ownUrl}`;
    set(updates.capacity, map.status, notices.capacity + detail);
    set(updates.blocked, map.status, notices.blocked + detail);
  }
  return { fingerprint: fingerprint(rows), updates };
}

export async function assertUnchanged(google: Pick<Google, 'batchGet'>, prepared: OfficeReturn): Promise<void> {
  const [fresh] = await google.batchGet([SHEET]);
  if (!fresh || fingerprint(fresh) !== prepared.fingerprint) {
    throw new Error('Sheet changed during publication. Run again from a fresh read.');
  }
}

export async function applyReturn(
  google: Pick<Google, 'batchGet' | 'batchUpdate'>,
  prepared: OfficeReturn,
  outcome: Outcome,
): Promise<number> {
  const data = prepared.updates[outcome];
  await assertUnchanged(google, prepared);
  if (!data.length) return 0;
  try {
    const count = await google.batchUpdate(data);
    if (count === data.length) return count;
  } catch {
    // Even a timeout can follow a successful write. Never replay a stale batch.
  }
  throw new Error('Sheet write outcome uncertain. Check Estado / Respuesta web and URL FINAL before running again.');
}
