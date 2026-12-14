import { readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { generatedListingEntries, generatedAdoptions } from './generated-batch';
import { SHEET_LISTINGS_FILE, appendPreviewEntries, publishedCatalogue, sheetCatalogue } from '../../lib/generated-intake';
import { intakeDrafts, intakeListingEntries } from './intake-batch';
import { ibizaListing, ibizaListingReleaseReadiness } from './ibiza-ap-k7r2';
import { ibizaRetiroCopy, ibizaRetiroListing, ibizaRetiroReleaseReadiness } from './ibiza-retiro-ap-l8v3';
import { canPublishListing, type Listing, type ListingCopy, type ListingReleaseReadiness } from '../../lib/listings';

/** Static fixtures use the future public projection; release state stays local. */
export const authoredListingEntries: { listing: Listing; copy?: ListingCopy; readiness: ListingReleaseReadiness; draftNotice: string }[] = [
  { listing: ibizaListing, readiness: ibizaListingReleaseReadiness,
    draftNotice: 'Borrador local · no publicar · información energética pendiente de verificar' },
  { listing: ibizaRetiroListing, copy: ibizaRetiroCopy, readiness: ibizaRetiroReleaseReadiness,
    draftNotice: 'Borrador local · no publicar · datos y permisos pendientes de confirmar' },
  ...intakeListingEntries,
];

const preview = appendPreviewEntries(authoredListingEntries, generatedListingEntries, generatedAdoptions);
const sheetFile = join(process.cwd(), SHEET_LISTINGS_FILE);
const catalogue = statSync(sheetFile, { throwIfNoEntry: false })
  ? sheetCatalogue(JSON.parse(readFileSync(sheetFile, 'utf8')), preview, intakeDrafts)
  : undefined;

export const listingEntries = catalogue?.entries ?? preview;
export const sheetPublicationIds = catalogue?.publicationIds;
export const sheetListingIds: ReadonlySet<string> = catalogue?.generatedIds ?? new Set<string>();

/** Sheet photos live outside the repository (AP_SHEET_MEDIA_DIR); authored ones stay in src/assets/properties. */
export function listingMediaDirectory(publicId: string): string {
  if (!sheetListingIds.has(publicId)) return join(process.cwd(), 'src/assets/properties', publicId);
  const root = process.env.AP_SHEET_MEDIA_DIR?.trim();
  if (!root) throw new Error(`AP_SHEET_MEDIA_DIR must point at the Sheet photos because ${SHEET_LISTINGS_FILE} exists.`);
  return join(resolve(root), publicId);
}

export function visibleListingEntries(includeDrafts: boolean) {
  return listingEntries.filter(({ listing, readiness }) => includeDrafts || canPublishListing(listing, readiness));
}

/** Same rule the property routes use to decide whether drafts are generated in this build. */
export function buildListingEntries() {
  return visibleListingEntries(import.meta.env.DEV || process.env.PROPERTY_DRAFT_PREVIEW === '1');
}

export const livePublication = () => publishedCatalogue(listingEntries, sheetListingIds);
