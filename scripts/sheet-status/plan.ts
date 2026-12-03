import { canPublishListing, type Listing, type ListingReleaseReadiness } from '../../src/lib/listings';
import { authoredCoverage } from './listing';
import {
  deriveIdentity,
  evaluateRow,
  readRow,
  type Access,
  type Covered,
  type HeaderMap,
  type Identity,
  type Missing,
  type RowFields,
} from './rules';

export interface DriveLookup {
  fileAccess(id: string, expect: 'file' | 'folder'): Promise<Access>;
  countImages(folderId: string): Promise<number>;
}

export interface AuthoredInfo {
  listing: Listing;
  /** Passes canPublishListing with its authored readiness. */
  ready: boolean;
}

export interface RowPlan {
  row: number;
  fields: RowFields;
  identity: Identity | null;
  authored: 'none' | 'ready' | 'not_ready';
  missing: Missing[];
}

export function authoredIndex(entries: readonly { listing: Listing; readiness: ListingReleaseReadiness }[]): Map<string, AuthoredInfo> {
  return new Map(entries.map(({ listing, readiness }) => [listing.publicId, { listing, ready: canPublishListing(listing, readiness) }]));
}

const DUPLICATE: Missing = { code: 'duplicate_id', label: 'identificador único (otra fila usa el mismo)' };
const ROUTE_TAKEN: Missing = { code: 'route_collision', label: 'URL FINAL única (ya la usa otra ficha)' };

export async function planRows(
  rows: unknown[][],
  map: HeaderMap,
  drive: DriveLookup,
  authored: ReadonlyMap<string, AuthoredInfo>,
): Promise<RowPlan[]> {
  const plans: RowPlan[] = [];
  for (let i = 1; i < rows.length; i++) {
    const fields = readRow(rows[i] ?? [], map);
    if (!fields.link) continue;
    const identity = deriveIdentity(fields);
    const info = identity ? authored.get(identity.publicId) : undefined;
    const covered: Covered = info ? authoredCoverage(info.listing) : {};
    const certificate = fields.certificateId ? await drive.fileAccess(fields.certificateId, 'file') : 'missing';
    const photosFolder = !covered.photos && fields.photosFolderId ? await drive.fileAccess(fields.photosFolderId, 'folder') : 'missing';
    const imageCount = photosFolder === 'ok' ? await drive.countImages(fields.photosFolderId!) : 0;
    const { missing } = evaluateRow(fields, { certificate, photosFolder, imageCount }, covered);
    plans.push({ row: i + 1, fields, identity, authored: info ? (info.ready ? 'ready' : 'not_ready') : 'none', missing });
  }

  const count = (key: (identity: Identity) => string) => {
    const seen = new Map<string, number>();
    for (const { identity } of plans) if (identity) seen.set(key(identity), (seen.get(key(identity)) ?? 0) + 1);
    return seen;
  };
  const ids = count((identity) => identity.publicId);
  const routes = count((identity) => identity.routeKey);
  const authoredRoutes = new Map([...authored.values()].map(({ listing }) => [listing.routeKey, listing.publicId]));
  for (const plan of plans) {
    if (!plan.identity) continue;
    const { publicId, routeKey } = plan.identity;
    if (ids.get(publicId)! > 1 || routes.get(routeKey)! > 1) plan.missing.push(DUPLICATE);
    const owner = authoredRoutes.get(routeKey);
    if (owner !== undefined && owner !== publicId) plan.missing.push(ROUTE_TAKEN);
  }
  return plans;
}

const publishable = (plan: RowPlan) => plan.fields.checked && plan.missing.length === 0 && plan.identity !== null;

/** Checked rows that pass the minimum, split by where their page comes from. */
export function selectRows(plans: RowPlan[]) {
  const ready = plans.filter(publishable);
  return {
    sheet: ready.filter((plan) => plan.authored === 'none'),
    authored: ready.filter((plan) => plan.authored === 'ready'),
    authoredNotReady: ready.filter((plan) => plan.authored === 'not_ready'),
  };
}

export interface CatalogueDiff {
  publish: RowPlan[];
  keep: RowPlan[];
  withdraw: { publicId: string; reason: string }[];
  authoredNotReady: RowPlan[];
}

function withdrawReason(publicId: string, plans: RowPlan[]): string {
  const rows = plans.filter((plan) => plan.identity?.publicId === publicId);
  if (rows.length === 0) return 'no Sheet row has this id in URL FINAL';
  return rows.map((plan) => {
    const why = [
      ...(plan.fields.checked ? [] : ['"Publicar en web" not checked']),
      ...(plan.missing.length ? [`missing ${plan.missing.map((m) => m.code).join(',')}`] : []),
    ];
    return `row ${plan.row}: ${why.join('; ') || 'dropped while building'}`;
  }).join(' | ');
}

/** `live` = ids production serves today; `targets` = rows that this run would publish. */
export function diffCatalogue(live: readonly string[], targets: RowPlan[], plans: RowPlan[]): CatalogueDiff {
  const liveSet = new Set(live);
  const targetIds = new Set(targets.map((plan) => plan.identity!.publicId));
  return {
    publish: targets.filter((plan) => !liveSet.has(plan.identity!.publicId)),
    keep: targets.filter((plan) => liveSet.has(plan.identity!.publicId)),
    withdraw: live.filter((id) => !targetIds.has(id)).map((publicId) => ({ publicId, reason: withdrawReason(publicId, plans) })),
    authoredNotReady: selectRows(plans).authoredNotReady,
  };
}

export function formatDiff(diff: CatalogueDiff): string[] {
  const describe = (plans: RowPlan[]) => plans.length
    ? plans.map((plan) => `${plan.identity!.publicId} (row ${plan.row}, ${plan.authored === 'none' ? 'Sheet' : 'authored'})`).join(', ')
    : 'none';
  const lines = [
    `diff: publish ${diff.publish.length}, keep ${diff.keep.length}, withdraw ${diff.withdraw.length}, authored not ready ${diff.authoredNotReady.length}`,
    `publish (new): ${describe(diff.publish)}`,
    `keep: ${describe(diff.keep)}`,
  ];
  if (diff.withdraw.length === 0) lines.push('withdraw: none');
  for (const { publicId, reason } of diff.withdraw) lines.push(`WITHDRAW ${publicId}: ${reason}`);
  if (diff.authoredNotReady.length) {
    lines.push(`authored, not ready: ${diff.authoredNotReady.map((plan) => `${plan.identity!.publicId} (row ${plan.row})`).join(', ')}`
      + ' (the Sheet asks to publish it, but its authored data is not production-ready)');
  }
  return lines;
}
