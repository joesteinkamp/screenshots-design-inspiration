// The platform taxonomy. Mirrors `platforms:` in the site's _config.yml — the
// site derives it from its top-level content directories, and this server only
// ever reads the generated api/*.json files, so the two must be kept in step
// by hand. This is the single place the values are listed.
export const PLATFORMS = ["Web", "iOS", "Android", "Email"] as const;

export type Platform = (typeof PLATFORMS)[number];

export type FormFactor = "tablet" | "foldable";

// ---------------------------------------------------------------------------
// The internal model. Both published indexes are normalised into this, so
// nothing outside data.ts needs to know which one it came from.
// ---------------------------------------------------------------------------

export interface Screenshot {
  /** Permanent id. Absent when only products.json is published. */
  id?: string;
  /** Exact file name: never Unicode-normalised, it has to round-trip. */
  file: string;
  title?: string;
  description?: string;
  tags: string[];
  form_factor?: FormFactor;
  type: "image" | "video";
}

export interface Product {
  name: string;
  platform: Platform;
  /** Folder relative to the site root, e.g. "Web/Airbnb". */
  path: string;
  /** Site-relative and unencoded, e.g. "/Web/Airbnb/". */
  gallery_url: string;
  category?: string;
  styles: string[];
  /**
   * Flows, patterns and audience. From products.json this is the whole
   * freeform list, category and style words included.
   */
  tags: string[];
  /** Every example the index names, sorted by file name. */
  screenshots: Screenshot[];
  /** Examples products.json counts but does not name: untagged, past its cap. */
  unlisted_count?: number;
}

export interface Library {
  source: "library" | "products";
  base_url: string;
  /** Sorted by name, then platform, so paging is stable. */
  products: Product[];
  byId: Map<string, { product: Product; screenshot: Screenshot }>;
}

// ---------------------------------------------------------------------------
// Wire formats
// ---------------------------------------------------------------------------

/** /api/library.json: the complete index. */
export interface LibraryJson {
  schema: number;
  generated_at: string;
  base_url: string;
  products: Array<{
    name: string;
    platform: Platform;
    path: string;
    gallery_url: string;
    category?: string | null;
    styles?: string[];
    tags?: string[];
    screenshots?: Array<{
      id?: string;
      file: string;
      title?: string;
      description?: string;
      tags?: string[];
      form_factor?: FormFactor;
      type?: "image" | "video";
    }>;
  }>;
}

/** /api/products.json: the older index, which lists 10 images per product. */
export interface ProductsJson {
  generated_at: string;
  base_url: string;
  products: Array<{
    name: string;
    platform: Platform;
    path: string;
    gallery_url: string;
    tags?: string[];
    images?: string[];
    image_count?: number;
    /** Every tagged file, including those past the 10-image cap. */
    image_tags?: Record<string, string[]>;
    tablet_images?: string[];
    foldable_images?: string[];
  }>;
}
