import { canPublishListing, type Listing, type ListingCopy, type ListingReleaseReadiness } from '../../src/lib/listings';
import { authoredCoverage } from './listing';
import {
  evaluateRow,
  finalUrlIdentity,
  linkIdentity,
  readRow,
  type Access,
  type Covered,
  type HeaderMap,
  type Identity,
  type Missing,
  type RowFields,
} from './rules';

export const SITE = 'https://alfaropartners.es';
export const pageUrl = (routeKey: string) => `${SITE}/inmuebles/${routeKey}/`;

export interface DriveLookup {
  fileAccess(id: string, expect: 'file' | 'folder'): Promise<Access>;
  countImages(folderId: string): Promise<number>;
}

export interface AuthoredInfo {
  listing: Listing;
  copy?: ListingCopy;
  /** Passes canPublishListing with its authored readiness. */
  ready: boolean;
}

/** Public id to route of every listing on the live site. */
export type LiveRoutes = ReadonlyMap<string, string>;

export interface RowPlan {
  row: number;
  fields: RowFields;
  identity: Identity | null;
  authored: boolean;
  missing: Missing[];
}

export function authoredIndex(entries: readonly { listing: Listing; copy?: ListingCopy; readiness: ListingReleaseReadiness }[]): Map<string, AuthoredInfo> {
  return new Map(entries.map(({ listing, copy, readiness }) => [listing.publicId, { listing, copy, ready: canPublishListing(listing, readiness) }]));
}

/** URL FINAL counts only when this row can own it: pasted or invented addresses never choose an identity. */
function rowIdentity(fields: RowFields, authored: ReadonlyMap<string, AuthoredInfo>, live: LiveRoutes): Identity | null {
  const own = linkIdentity(fields);
  const fixed = finalUrlIdentity(fields.finalUrl);
  const usable = fixed && (fixed.publicId === own?.publicId || authored.has(fixed.publicId) || live.has(fixed.publicId)) ? fixed : own;
  if (!usable) return null;
  const routeKey = live.get(usable.publicId) ?? authored.get(usable.publicId)?.listing.routeKey ?? usable.routeKey;
  return { publicId: usable.publicId, routeKey };
}

const isOwnUrl = (value: string, routeKey: string) =>
  ['', pageUrl(routeKey), pageUrl(routeKey).slice(0, -1)].includes(value.replace('https://www.', 'https://'));

export async function planRows(
  rows: unknown[][],
  map: HeaderMap,
  drive: DriveLookup,
  authored: ReadonlyMap<string, AuthoredInfo>,
  live: LiveRoutes = new Map(),
): Promise<RowPlan[]> {
  const plans: RowPlan[] = [];
  for (let i = 1; i < rows.length; i++) {
    const fields = readRow(rows[i] ?? [], map);
    if (!fields.link && !fields.address && !fields.finalUrl && !fields.checked) continue;
    const identity = rowIdentity(fields, authored, live);
    const info = identity ? authored.get(identity.publicId) : undefined;
    const covered: Covered = info ? authoredCoverage(info.listing) : {};
    const certificate = fields.certificateId ? await drive.fileAccess(fields.certificateId, 'file') : 'missing';
    const photosFolder = !covered.photos && fields.photosFolderId ? await drive.fileAccess(fields.photosFolderId, 'folder') : 'missing';
    const imageCount = photosFolder === 'ok' ? await drive.countImages(fields.photosFolderId!) : 0;
    const { missing } = evaluateRow(fields, { certificate, photosFolder, imageCount }, covered);
    if (identity && !isOwnUrl(fields.finalUrl, identity.routeKey)) {
      missing.push({ code: 'final_url', label: `URL FINAL (déjala vacía o con ${pageUrl(identity.routeKey)})`, review: true });
    }
    if (info && !info.ready) missing.push({ code: 'authored', label: 'ficha web (pendiente del responsable técnico)', review: true });
    plans.push({ row: i + 1, fields, identity, authored: info !== undefined, missing });
  }

  const authoredRoutes = new Map([...authored.values()].map(({ listing }) => [listing.routeKey, listing.publicId]));
  for (const plan of plans) {
    if (!plan.identity) continue;
    const { publicId, routeKey } = plan.identity;
    const others = plans.filter((other) => other !== plan
      && (other.identity?.publicId === publicId || other.identity?.routeKey === routeKey)).map(({ row }) => row);
    if (others.length) {
      plan.missing.push({
        code: 'duplicate_id', label: `Link Actempus o URL FINAL (repetido en la fila ${others.join(' y ')})`, review: true,
      });
    }
    const owner = authoredRoutes.get(routeKey);
    if (owner !== undefined && owner !== publicId) {
      plan.missing.push({ code: 'route_collision', label: 'URL FINAL (ya la usa otra ficha)', review: true });
    }
  }
  return plans;
}

export const isReady = (plan: RowPlan) => plan.fields.checked && plan.missing.length === 0 && plan.identity !== null;

/**
 * publish: goes out with the data of the row. held: the page stays as it was. withdraw: the page goes away.
 * conflict: was asked for and cannot go out. idle: nobody asked for it.
 */
export type Outcome = 'publish' | 'held' | 'withdraw' | 'conflict' | 'idle';

export interface Decision {
  outcomes: ReadonlyMap<RowPlan, Outcome>;
  /** Live listings that stay exactly as published, with or without a row. */
  held: string[];
  /** Live listings that no row mentions any more. */
  orphans: string[];
  /**
   * Routes the uploader may remove. Besides what is withdrawn now, it covers what an interrupted run left behind:
   * once the site records what it publishes, a page outside that record was never finished.
   */
  withdrawals: string[];
  /** The office asked to empty the site; the last listing has to stay. */
  keepsLast: boolean;
}

/** Each row is decided on its own: nothing a row contains can stop or remove another one. */
export function decide(plans: RowPlan[], live: LiveRoutes, firstRun: boolean): Decision {
  const outcome = (plan: RowPlan, mayWithdraw: boolean): Outcome => {
    const { identity, fields, missing } = plan;
    if (isReady(plan)) return 'publish';
    if (!identity || !live.has(identity.publicId)) return fields.checked ? 'conflict' : 'idle';
    return fields.unchecked && mayWithdraw && !missing.some(({ code }) => code === 'duplicate_id') ? 'withdraw' : 'held';
  };
  const build = (mayWithdraw: boolean) => {
    const outcomes = new Map(plans.map((plan) => [plan, outcome(plan, mayWithdraw)]));
    const ids = (wanted: Outcome) => new Set([...outcomes].filter(([, value]) => value === wanted).map(([plan]) => plan.identity!.publicId));
    const [published, withdrawn] = [ids('publish'), ids('withdraw')];
    return { outcomes, published, withdrawn, held: [...live.keys()].filter((id) => !published.has(id) && !withdrawn.has(id)) };
  };
  let result = build(!firstRun);
  const keepsLast = result.withdrawn.size > 0 && result.published.size + result.held.length === 0;
  if (keepsLast) result = build(false);
  const mentioned = new Set(plans.map(({ identity }) => identity?.publicId));
  const staying = new Set([...result.published, ...result.held]);
  return {
    outcomes: result.outcomes,
    held: result.held,
    orphans: result.held.filter((id) => !mentioned.has(id)),
    withdrawals: [...new Set(plans.filter(({ identity, fields }) => identity && !staying.has(identity.publicId)
      && (!firstRun || (fields.unchecked && fields.finalUrl !== ''))).map(({ identity }) => identity!.routeKey))],
    keepsLast,
  };
}
