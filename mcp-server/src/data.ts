import type {
  Library,
  LibraryJson,
  Product,
  ProductsJson,
  Screenshot,
} from "./types.js";

const DEFAULT_BASE_URL = "https://screenshots.designknowledgebase.com";
const LIBRARY_PATH = "/api/library.json";
const PRODUCTS_PATH = "/api/products.json";

const CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour
const INDEX_TIMEOUT_MS = 30_000;
const IMAGE_TIMEOUT_MS = 20_000;

/** SCREENSHOTS_TIMEOUT_MS, when set, replaces both fetch timeouts. */
function timeoutMs(fallback: number): number {
  const override = Number(process.env.SCREENSHOTS_TIMEOUT_MS);
  return Number.isInteger(override) && override > 0 ? override : fallback;
}

let cached: { library: Promise<Library>; at: number } | null = null;

function getBaseUrl(): string {
  return (process.env.SCREENSHOTS_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, "");
}

export function fetchLibrary(): Promise<Library> {
  const now = Date.now();
  if (cached && now - cached.at < CACHE_TTL_MS) {
    return cached.library;
  }

  const entry = { library: loadLibrary(getBaseUrl()), at: now };
  cached = entry;
  // A failed load must not be served for the next hour.
  entry.library.catch(() => {
    if (cached === entry) cached = null;
  });
  return entry.library;
}

/** Returns null on 404. Every other failure throws. */
async function fetchJson<T>(url: string): Promise<T | null> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs(INDEX_TIMEOUT_MS)) });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
    return (await res.json()) as T;
  } catch (err) {
    throw new Error(`Failed to fetch ${url}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

async function loadLibrary(host: string): Promise<Library> {
  const library = await fetchJson<LibraryJson>(host + LIBRARY_PATH);
  if (library) {
    return buildLibrary("library", library.base_url, host, fromLibraryJson(library));
  }

  // The site has not published library.json yet.
  const index = await fetchJson<ProductsJson>(host + PRODUCTS_PATH);
  if (!index) {
    throw new Error(`Failed to fetch the screenshot index: ${host}${PRODUCTS_PATH} was not found`);
  }
  return buildLibrary("products", index.base_url, host, fromProductsJson(index));
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function buildLibrary(
  source: Library["source"],
  baseUrl: string | undefined,
  host: string,
  products: Product[]
): Library {
  products.sort(
    (a, b) =>
      compare(a.name.toLowerCase(), b.name.toLowerCase()) ||
      compare(a.platform, b.platform) ||
      compare(a.path, b.path)
  );

  const byId: Library["byId"] = new Map();
  for (const product of products) {
    product.screenshots.sort((a, b) => compare(a.file, b.file));
    for (const screenshot of product.screenshots) {
      if (screenshot.id) byId.set(screenshot.id, { product, screenshot });
    }
  }

  // Jekyll derives base_url from site.config url/baseurl, which can be unset.
  // Fall back to the host the index came from so every URL is absolute.
  const base_url =
    baseUrl && /^https?:\/\//i.test(baseUrl) ? baseUrl.replace(/\/+$/, "") : host;

  return { source, base_url, products, byId };
}

const typeOf = (file: string): Screenshot["type"] => (/\.mp4$/i.test(file) ? "video" : "image");

function fromLibraryJson(json: LibraryJson): Product[] {
  return json.products.map((p) => ({
    name: p.name,
    platform: p.platform,
    path: p.path,
    gallery_url: p.gallery_url,
    category: p.category || undefined,
    styles: p.styles ?? [],
    tags: p.tags ?? [],
    screenshots: (p.screenshots ?? []).map((s) => ({
      id: s.id,
      file: s.file,
      title: s.title,
      description: s.description,
      tags: s.tags ?? [],
      form_factor: s.form_factor,
      type: s.type ?? typeOf(s.file),
    })),
  }));
}

function fromProductsJson(json: ProductsJson): Product[] {
  return json.products.map((p) => {
    const imageTags = p.image_tags ?? {};
    // `images` stops at 10 and the other lists name only some files, so the
    // fullest set of examples is the union. Other files past the cap are
    // named nowhere, so they are counted instead of silently dropped.
    const files = new Set([
      ...(p.images ?? []).map((path) => path.slice(path.lastIndexOf("/") + 1)),
      ...Object.keys(imageTags),
      ...(p.tablet_images ?? []),
      ...(p.foldable_images ?? []),
    ]);
    const tablet = new Set(p.tablet_images);
    const foldable = new Set(p.foldable_images);

    return {
      name: p.name,
      platform: p.platform,
      path: p.path,
      gallery_url: p.gallery_url,
      styles: [],
      tags: p.tags ?? [],
      unlisted_count: Math.max(0, (p.image_count ?? 0) - files.size) || undefined,
      screenshots: [...files].map((file) => ({
        file,
        tags: Object.hasOwn(imageTags, file) ? imageTags[file] : [],
        form_factor: tablet.has(file) ? "tablet" : foldable.has(file) ? "foldable" : undefined,
        type: typeOf(file),
      })),
    };
  });
}

/** Absolute URL for a site-relative path, encoding each segment. */
export function siteUrl(baseUrl: string, path: string): string {
  // File and folder names hold spaces, U+202F and other special characters.
  const encoded = path.replace(/^\/+/, "").split("/").map(encodeURIComponent).join("/");
  return `${baseUrl}/${encoded}`;
}

export async function fetchImageAsBase64(
  url: string
): Promise<{ data: string; mimeType: string } | null> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs(IMAGE_TIMEOUT_MS)) });
    if (!res.ok) return null;

    const contentType = res.headers.get("content-type") || "image/png";
    const buffer = await res.arrayBuffer();
    const data = Buffer.from(buffer).toString("base64");

    return { data, mimeType: contentType };
  } catch {
    return null;
  }
}
