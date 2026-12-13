/** Public property projection. This is not a CRM record or a publication workflow. */
export type ListingMediaSource = {
  url: string;
  width: number;
  height: number;
};

export type ListingImage = {
  /** Authored stable public identity; optional for existing fixtures without a report. */
  id?: string;
  alt: string;
  scene: 'living' | 'kitchen' | 'bedroom' | 'bathroom' | 'detail' | 'circulation';
  large: ListingMediaSource;
  compact: ListingMediaSource;
};


export type ListingVideo = {
  url: string;
  poster: ListingMediaSource;
  title: string;
  captionsUrl?: string;
};

export type ListingDocument = {
  url: string;
  title: string;
  format: 'pdf';
};

/** Contractual collaboration line, shown only on that supplier's listings. */
export const supplierCollaborationNotice = {
  arctempus: 'Comercialización en colaboración con Labotec Market S.L. y Arctempus.',
} as const;

export type ListingSupplier = keyof typeof supplierCollaborationNotice;

export type Listing = {
  publicId: string;
  routeKey: string;
  supplier?: ListingSupplier;
  propertyType: 'apartment' | 'house';
  transaction: 'sale' | 'rent';
  availability: 'available' | 'reserved' | 'sold' | 'unconfirmed';
  location: {
    displayName: string;
    neighborhood: string;
    district: string;
    city: string;
    precision: 'neighborhood' | 'street' | 'full';
  };
  price: { amount: number; currency: 'EUR' };
  area: { squareMeters: number; measurement: 'built' | 'usable' | 'unspecified' };
  rooms: { bedrooms: number; bathrooms: number };
  energy: {
    rating: 'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G' | null;
    consumptionKwhPerSquareMeterYear?: number;
    emissionsKgPerSquareMeterYear?: number;
  };
  editorial: {
    title: string;
    summary: string;
    highlights: string[];
    introduction: { title: string; body: string };
  };
  features?: { label: string; value: string }[];
  media: {
    hero: ListingImage;
    gallery: ListingImage[];
    /** Additional approved images, not forced into the traditional gallery. */
    reportImages?: ListingImage[];
    film: ListingVideo | null;
    virtualTour: { url: string; title: string } | null;
    slides: ListingDocument | null;
    dossier: ListingDocument | null;
    floorPlan: ListingImage | null;
  };
  contact: {
    name: string;
    role: string;
    portrait: ListingMediaSource | null;
    profileUrl: string | null;
    kind?: 'professional' | 'team';
    email: string;
    phone: string;
  };
};

/** What the office changes from the Sheet, also on a page whose copy, photos and tour are authored. */
export type OfficeFacts = Pick<Listing, 'availability' | 'price' | 'area' | 'rooms' | 'energy'>;

/** Authored copy that repeats facts, so a change in the Sheet never contradicts the text. */
export type ListingCopy = (facts: OfficeFacts) => Listing['editorial'];

export const factsFrom = ({ availability, price, area, rooms, energy }: Listing): OfficeFacts =>
  ({ availability, price, area, rooms, energy });

export function withFacts({ listing, copy }: { listing: Listing; copy?: ListingCopy }, facts: OfficeFacts): Listing {
  return { ...listing, ...facts, editorial: copy?.(facts) ?? listing.editorial };
}

/** Shown over the photo, so nobody asks to visit a listing that is gone. */
export const marketNotice = (availability: Listing['availability']): string | null =>
  ({ reserved: 'Reservada', sold: 'Vendida' } as Partial<Record<Listing['availability'], string>>)[availability] ?? null;

/** Page of the area guide that covers the listing, if there is one. */
export function zonePage({ neighborhood, district }: Listing['location']): string | null {
  if (neighborhood === 'Ibiza') return 'zonas/ibiza/';
  return ({ Retiro: 'zonas/retiro/', Salamanca: 'zonas/barrio-de-salamanca/' } as Record<string, string>)[district] ?? null;
}

const NUMBERS = ['cero', 'un', 'dos', 'tres', 'cuatro', 'cinco', 'seis', 'siete', 'ocho', 'nueve', 'diez'];

/** "un baño", "tres dormitorios". */
export const countInWords = (n: number, one: string, many: string) => `${NUMBERS[n] ?? n} ${n === 1 ? one : many}`;
export const squareMeters = (n: number) => `${new Intl.NumberFormat('es-ES', { maximumFractionDigits: 1 }).format(n)} m²`;

/** Kept outside Listing so release blockers cannot become public API fields. */
export type ListingReleaseReadiness = {
  ready: boolean;
  blockers: readonly string[];
};

export function canPublishListing(listing: Listing, readiness: ListingReleaseReadiness): boolean {
  return readiness.ready
    && readiness.blockers.length === 0
    && listing.energy.rating !== null
    && listing.availability !== 'unconfirmed';
}

/** One approved media inventory shared by static serving and the guided tour's references. */
export function listingImages(listing: Listing): ListingImage[] {
  const images = [...listing.media.gallery, ...(listing.media.reportImages ?? [])];
  return images.filter((image, index) => images.findIndex((other) => other.large.url === image.large.url) === index);
}
