import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { fetchLibrary, fetchImageAsBase64, siteUrl } from "./data.js";
import { HOW_TO_USE } from "./instructions.js";
import { PLATFORMS } from "./types.js";
import type { Library, Platform, Product, Screenshot } from "./types.js";

// One enum for every platform-filtered tool, so the list can't drift between them.
const platformEnum = () => z.enum(PLATFORMS);
const PLATFORM_LIST = PLATFORMS.join(", ");

// Device form factor, from the flag each screenshot carries. "phone" means a
// capture that is neither a tablet nor a foldable shot.
const FORM_FACTORS = ["phone", "tablet", "foldable"] as const;
type FormFactorFilter = (typeof FORM_FACTORS)[number];
const formFactorArg = () =>
  z
    .enum(FORM_FACTORS)
    .optional()
    .describe(
      "Filter by device form factor: phone, tablet (iPad captures), or foldable (unfolded foldable captures, Android)"
    );

const categoryArg = () =>
  z
    .string()
    .optional()
    .describe(
      "Product category, exact name from list_tags (what kind of product it is). Use it to see what is conventional."
    );
const styleArg = () =>
  z
    .string()
    .optional()
    .describe("Visual style, exact name from list_tags. Use it to find a particular look.");

const limitArg = (fallback: number, max: number, what: string) =>
  z.number().int().min(1).max(max).default(fallback).describe(`${what} (default ${fallback}, max ${max})`);
const offsetArg = () =>
  z
    .number()
    .int()
    .min(0)
    .default(0)
    .describe("Results to skip. Pass the previous result's next_offset to get the next page.");

// Examples in product lists: at most 10 per product, and about 40 per response,
// so a 20-product page stays under the ~50,000 characters at which clients stop
// showing a result inline. get_product_screenshots reaches the rest.
const PRODUCT_EXAMPLES = 10;
const LIST_EXAMPLES = 40;

type Content =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

const text = (value: string) => ({ content: [{ type: "text" as const, text: value }] });
const json = (value: unknown) => text(JSON.stringify(value));

function paginate<T>(items: T[], limit: number, offset: number) {
  const page = items.slice(offset, offset + limit);
  const end = offset + page.length;
  return {
    page,
    meta: {
      total: items.length,
      count: page.length,
      offset,
      next_offset: end < items.length ? end : null,
    },
  };
}

// Clients such as Claude Code stop showing a result inline at about 50,000
// characters.
const MAX_RESULT_CHARS = 48_000;

/**
 * One page of results. A page too long to read is cut short, and next_offset
 * points at the first result left out, so paging still visits each one once.
 */
function pageResult(
  head: object,
  page: { total: number; offset: number },
  key: "products" | "screenshots",
  items: unknown[],
  tail: object = {}
) {
  const { total, offset } = page;
  const build = (count: number) =>
    JSON.stringify({
      ...head,
      total,
      count,
      offset,
      next_offset: offset + count < total ? offset + count : null,
      ...tail,
      truncated:
        count < items.length
          ? `Page shortened from ${items.length} to stay readable; continue at next_offset.`
          : undefined,
      [key]: items.slice(0, count),
    });

  // The spare 32 covers the digits of count and next_offset.
  let room = MAX_RESULT_CHARS - build(0).length - 32;
  let count = 0;
  for (const item of items) {
    room -= JSON.stringify(item).length + 1;
    // Always return at least one, or next_offset could never advance.
    if (room < 0 && count > 0) break;
    count++;
  }
  return text(build(count));
}

const lower = (values: string[]) => values.map((v) => v.toLowerCase());

/** Lower-cased search terms. Blank ones are dropped: "" would match everything. */
const needlesOf = (values?: string[]) => lower(values ?? []).filter((v) => v.trim() !== "");

const fuzzy = (needle: string, haystack: string[]) =>
  haystack.some((h) => h.includes(needle) || needle.includes(h));

function tagsMatch(needles: string[], haystack: string[], mode: "all" | "any"): boolean {
  return mode === "all"
    ? needles.every((n) => fuzzy(n, haystack))
    : needles.some((n) => fuzzy(n, haystack));
}

/** Every product-level word: category, styles and the remaining tags. */
const productTags = (p: Product) => [
  ...new Set([...(p.category ? [p.category] : []), ...p.styles, ...p.tags]),
];

function isFormFactor(s: Screenshot, formFactor: FormFactorFilter): boolean {
  if (formFactor !== "phone") return s.form_factor === formFactor;
  return s.type === "image" && !s.form_factor;
}

const matchesFormFactor = (p: Product, formFactor?: FormFactorFilter) =>
  !formFactor || p.screenshots.some((s) => isFormFactor(s, formFactor));

/**
 * Explains why a category/style filter cannot be applied, so it is never
 * silently ignored or answered with a bare zero.
 */
function taxonomyProblem(library: Library, category?: string, style?: string): string | null {
  if (!category && !style) return null;
  if (library.source === "products") {
    return "Category and style filters are not available: the site has not published them yet. Drop category/style and search by tags instead.";
  }
  const checks = [
    ["category", category, library.products.flatMap((p) => p.category ?? [])],
    ["style", style, library.products.flatMap((p) => p.styles)],
  ] as const;
  for (const [kind, value, known] of checks) {
    if (value && !lower(known).includes(value.toLowerCase())) {
      return `Unknown ${kind} "${value}". Valid values: ${[...new Set(known)].sort().join(", ")}.`;
    }
  }
  return null;
}

function matchesTaxonomy(p: Product, category?: string, style?: string): boolean {
  if (category && p.category?.toLowerCase() !== category.toLowerCase()) return false;
  if (style && !lower(p.styles).includes(style.toLowerCase())) return false;
  return true;
}

const galleryUrl = (library: Library, p: Product) => siteUrl(library.base_url, p.gallery_url);

/** The one shape a screenshot takes in every result. Absent fields are omitted. */
function screenshotOut(library: Library, p: Product, s: Screenshot) {
  return {
    id: s.id,
    filename: s.file,
    title: s.title,
    description: s.description,
    tags: s.tags,
    type: s.type,
    form_factor: s.form_factor,
    // Pre-encoded: callers should use this, not build URLs from the file name.
    download_url: siteUrl(library.base_url, `${p.path}/${s.file}`),
    page_url: s.id ? `${galleryUrl(library, p)}#${s.id}` : undefined,
  };
}

function productHead(library: Library, p: Product) {
  const videos = p.screenshots.filter((s) => s.type === "video").length;
  return {
    name: p.name,
    platform: p.platform,
    category: p.category,
    styles: p.styles.length > 0 ? p.styles : undefined,
    tags: p.tags,
    image_count: p.screenshots.length,
    video_count: videos || undefined,
    // Only on the old index: examples that exist but cannot be listed.
    unlisted_count: p.unlisted_count,
    gallery_url: galleryUrl(library, p),
  };
}

/**
 * A page of products, each with a capped set of examples: the larger the page,
 * the fewer each. `relevance` puts the examples that caused the match first, so
 * the cap does not hide them.
 */
function productsOut(library: Library, page: Product[], relevance?: (s: Screenshot) => number) {
  const each = Math.max(1, Math.min(PRODUCT_EXAMPLES, Math.floor(LIST_EXAMPLES / page.length)));
  return page.map((p) => {
    const ordered = relevance
      ? [...p.screenshots].sort((a, b) => relevance(b) - relevance(a))
      : p.screenshots;
    const screenshots = ordered.slice(0, each).map((s) => screenshotOut(library, p, s));
    return {
      ...productHead(library, p),
      download_urls: screenshots.map((s) => s.download_url),
      screenshots,
    };
  });
}

function countTags(values: string[]) {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || (a.tag < b.tag ? -1 : 1));
}

/** Appends the images themselves. Videos stay URLs: they are never inlined. */
async function attachImages(
  content: Content[],
  shots: Array<ReturnType<typeof screenshotOut>>
) {
  const results = await Promise.all(
    shots.map(async (shot) => ({
      shot,
      image: shot.type === "video" ? null : await fetchImageAsBase64(shot.download_url),
    }))
  );

  let attempted = 0;
  let fetched = 0;
  for (const { shot, image } of results) {
    const label = `[${shot.id ? `${shot.id} ` : ""}${shot.filename}]`;
    if (shot.type === "video") {
      content.push({ type: "text", text: `${label} is a video, not attached: ${shot.download_url}` });
      continue;
    }
    attempted++;
    if (!image) {
      content.push({ type: "text", text: `${label} could not be fetched: ${shot.download_url}` });
      continue;
    }
    fetched++;
    const tags = shot.tags.length > 0 ? ` tags: ${shot.tags.join(", ")}` : "";
    content.push({ type: "text", text: `${label}${tags}` });
    content.push({ type: "image", data: image.data, mimeType: image.mimeType });
  }

  if (attempted > 0 && fetched === 0) {
    content.push({
      type: "text",
      text: "Could not fetch any images. Download URLs are included in the metadata above — try fetching them directly, or call again with include_images=false.",
    });
  }
}

const includeImagesArg = () =>
  z
    .boolean()
    .default(true)
    .describe(
      "When false, skip base64 image payloads and return metadata + download URLs only. Use this when saving to disk or when you only need URLs."
    );

export function registerTools(server: McpServer) {
  // 1. search_by_tags
  server.tool(
    "search_by_tags",
    "Find PRODUCTS by product-level tags, category or style words (e.g. 'Dark Mode', 'Minimalist', 'SaaS Dashboard'). To find a kind of screen (onboarding, checkout, empty state) use search_screenshots_by_tags instead. list_tags shows the valid tags.",
    {
      tags: z.array(z.string()).describe("Tags to search for"),
      match: z.enum(["all", "any"]).default("any").describe("Match all tags or any tag"),
      limit: limitArg(20, 100, "Products per page"),
      offset: offsetArg(),
    },
    async ({ tags, match, limit, offset }) => {
      const library = await fetchLibrary();
      const needles = needlesOf(tags);
      const matches = library.products.filter(
        (p) => needles.length > 0 && tagsMatch(needles, lower(productTags(p)), match)
      );
      const { page, meta } = paginate(matches, limit, offset);

      return pageResult({}, meta, "products", productsOut(library, page), {
        message:
          meta.total === 0
            ? `No products found matching tags: ${tags.join(", ")}. Use list_tags to see available tags.`
            : undefined,
      });
    }
  );

  // 2. get_product_screenshots
  server.tool(
    "get_product_screenshots",
    "Open the screenshots of ONE product you can name. Pages through all of them with offset (up to 10 per call). By default returns base64 images for in-chat viewing; set include_images=false to get just metadata + download URLs (no base64). To save images to disk, call with include_images=false and fetch each download_url with your own tools. If you already have screenshot ids, use get_screenshots.",
    {
      product: z.string().describe("Product name (e.g. 'Airbnb', 'Stripe')"),
      platform: platformEnum().optional().describe("Filter by platform"),
      limit: limitArg(4, 10, "Number of images to return"),
      offset: offsetArg(),
      include_images: includeImagesArg(),
    },
    async ({ product, platform, limit, offset, include_images }) => {
      const library = await fetchLibrary();
      const searchName = product.toLowerCase();
      const onPlatform = library.products.filter((p) => !platform || p.platform === platform);

      let match = onPlatform.find((p) => p.name.toLowerCase() === searchName);
      if (!match) {
        const partials = onPlatform.filter((p) => p.name.toLowerCase().includes(searchName));
        if (partials.length === 0) {
          return text(
            `Product "${product}" not found. Use browse_by_platform or search_by_tags to find products.`
          );
        }
        if (partials.length > 1) {
          return text(
            `Multiple matches for "${product}": ${partials.map((p) => `${p.name} (${p.platform})`).join(", ")}. Please be more specific.`
          );
        }
        match = partials[0];
      }

      const name = match.name.toLowerCase();
      const found: Platform = match.platform;
      const others = platform
        ? []
        : library.products
            .filter((p) => p.name.toLowerCase() === name && p.platform !== found)
            .map((p) => p.platform);

      const { page, meta } = paginate(match.screenshots, limit, offset);
      const screenshots = page.map((s) => screenshotOut(library, match, s));
      const content: Content[] = [
        {
          type: "text",
          text: JSON.stringify({
            ...productHead(library, match),
            other_platforms: others.length > 0 ? others : undefined,
            note:
              others.length > 0
                ? `Showing ${found}. "${match.name}" also exists on ${others.join(", ")}: pass platform to see it.`
                : undefined,
            ...meta,
            download_urls: screenshots.map((s) => s.download_url),
            screenshots,
            how_to_use: HOW_TO_USE,
          }),
        },
      ];

      if (include_images) await attachImages(content, screenshots);
      return { content };
    }
  );

  // 3. get_screenshots
  server.tool(
    "get_screenshots",
    "Open specific screenshots by their ids (from any search result or a gallery page URL), across products. Returns each one's title, description, tags and URLs, plus the images unless include_images=false.",
    {
      ids: z.array(z.string()).min(1).max(10).describe("1-10 screenshot ids"),
      include_images: includeImagesArg(),
    },
    async ({ ids, include_images }) => {
      const library = await fetchLibrary();
      // Accept "#id" and whole page URLs as well as bare ids.
      const wanted = [
        ...new Set(ids.map((id) => id.slice(id.lastIndexOf("#") + 1).trim().toLowerCase())),
      ];
      const screenshots = wanted.flatMap((id) => {
        const hit = library.byId.get(id);
        if (!hit) return [];
        const { product, screenshot } = hit;
        return [
          {
            ...screenshotOut(library, product, screenshot),
            product_name: product.name,
            platform: product.platform,
            category: product.category,
            styles: product.styles.length > 0 ? product.styles : undefined,
            gallery_url: galleryUrl(library, product),
          },
        ];
      });
      const content: Content[] = [
        {
          type: "text",
          text: JSON.stringify({
            count: screenshots.length,
            unknown_ids: wanted.filter((id) => !library.byId.has(id)),
            note:
              library.source === "products"
                ? "The site has not published screenshot ids yet, so no id can be looked up. Use get_product_screenshots instead."
                : undefined,
            screenshots,
            how_to_use: HOW_TO_USE,
          }),
        },
      ];

      if (include_images) await attachImages(content, screenshots);
      return { content };
    }
  );

  // 4. browse_by_platform
  server.tool(
    "browse_by_platform",
    `List every product on one platform (${PLATFORM_LIST}), alphabetically, optionally narrowed by category, style or form factor. Returns metadata and URLs only — use get_product_screenshots or get_screenshots to see images.`,
    {
      platform: platformEnum().describe("Platform to browse"),
      category: categoryArg(),
      style: styleArg(),
      form_factor: formFactorArg(),
      limit: limitArg(20, 100, "Products per page"),
      offset: offsetArg(),
    },
    async ({ platform, category, style, form_factor, limit, offset }) => {
      const library = await fetchLibrary();
      const problem = taxonomyProblem(library, category, style);
      const filtered = problem
        ? []
        : library.products.filter(
            (p) =>
              p.platform === platform &&
              matchesTaxonomy(p, category, style) &&
              matchesFormFactor(p, form_factor)
          );
      const { page, meta } = paginate(filtered, limit, offset);
      const relevance = form_factor
        ? (s: Screenshot) => Number(isFormFactor(s, form_factor))
        : undefined;

      return pageResult(
        { platform, category, style, form_factor: form_factor || null },
        meta,
        "products",
        productsOut(library, page, relevance),
        { limit, message: problem ?? undefined }
      );
    }
  );

  // 5. search_inspiration
  server.tool(
    "search_inspiration",
    "Ranked PRODUCT search that combines filters: free-text query, category, style, product_tags and screenshot_tags (supply at least one). E.g. category or style plus screenshot_tags=['Dashboard'] returns matching products that have a Dashboard screenshot, and lists those screenshots first. Use list_tags to discover valid values.",
    {
      query: z
        .string()
        .optional()
        .describe("Free-text query across product names, product tags, and screenshot tags (e.g. 'onboarding flow')"),
      category: categoryArg(),
      style: styleArg(),
      product_tags: z
        .array(z.string())
        .optional()
        .describe("Narrow to products whose product-level tags, category or styles match these (case-insensitive, substring match)"),
      screenshot_tags: z
        .array(z.string())
        .optional()
        .describe("Narrow to products that have at least one screenshot tagged with these"),
      tag_match: z
        .enum(["all", "any"])
        .default("all")
        .describe("Within each tag array, require all tags to match or any"),
      platform: platformEnum().optional().describe("Filter by platform"),
      form_factor: formFactorArg(),
      limit: limitArg(20, 100, "Products per page"),
      offset: offsetArg(),
    },
    async ({ query, category, style, product_tags, screenshot_tags, tag_match, platform, form_factor, limit, offset }) => {
      const productNeedles = needlesOf(product_tags);
      const screenshotNeedles = needlesOf(screenshot_tags);
      if (!query && !category && !style && productNeedles.length === 0 && screenshotNeedles.length === 0) {
        return text("Provide at least one of: query, category, style, product_tags, or screenshot_tags.");
      }

      const library = await fetchLibrary();
      const problem = taxonomyProblem(library, category, style);
      const keywords = (query || "")
        .toLowerCase()
        .split(/\s+/)
        .filter((w) => w.length > 1);

      const scored = (problem ? [] : library.products)
        .filter(
          (p) =>
            (!platform || p.platform === platform) &&
            matchesTaxonomy(p, category, style) &&
            matchesFormFactor(p, form_factor)
        )
        .map((p) => {
          const tags = lower(productTags(p));
          const shotTags = [...new Set(lower(p.screenshots.flatMap((s) => s.tags)))];
          if (productNeedles.length > 0 && !tagsMatch(productNeedles, tags, tag_match)) {
            return { product: p, score: 0 };
          }
          if (screenshotNeedles.length > 0 && !tagsMatch(screenshotNeedles, shotTags, tag_match)) {
            return { product: p, score: 0 };
          }

          // Filter-only searches (no free-text) get a baseline score.
          let score = keywords.length === 0 ? 1 : 0;
          const name = p.name.toLowerCase();
          for (const kw of keywords) {
            if (name.includes(kw)) score += 3;
            if (tags.includes(kw)) score += 2;
            else if (fuzzy(kw, tags)) score += 1;
            if (shotTags.includes(kw)) score += 2;
            else if (fuzzy(kw, shotTags)) score += 1;
          }
          return { product: p, score };
        })
        .filter((s) => s.score > 0)
        // Stable sort: ties stay in name order, so pages never overlap.
        .sort((a, b) => b.score - a.score);

      const { page, meta } = paginate(scored, limit, offset);
      const shotNeedles = [...screenshotNeedles, ...keywords];
      const relevance = (s: Screenshot) => {
        const tags = lower(s.tags);
        const hits = shotNeedles.filter((n) => fuzzy(n, tags)).length;
        return hits + (form_factor && isFormFactor(s, form_factor) ? shotNeedles.length + 1 : 0);
      };

      const products = productsOut(
        library,
        page.map((s) => s.product),
        relevance
      ).map((product, i) => ({ ...product, relevance_score: page[i].score }));

      return pageResult(
        {
          query: query || null,
          category,
          style,
          product_tags: product_tags || [],
          screenshot_tags: screenshot_tags || [],
          tag_match,
          form_factor: form_factor || null,
        },
        meta,
        "products",
        products,
        {
          message:
            problem ??
            (meta.total === 0
              ? "No results. Try different keywords or use list_tags to see available tags."
              : undefined),
        }
      );
    }
  );

  // 6. list_tags
  server.tool(
    "list_tags",
    "List the valid search values with counts: categories, styles, product tags and screenshot tags (screen types and UI elements). Call this before filtering. Each list is paged separately with the same limit and offset.",
    {
      platform: platformEnum().optional().describe("Filter tags to a specific platform"),
      level: z
        .enum(["product", "screenshot", "all"])
        .default("all")
        .describe("'product' for categories, styles and product tags; 'screenshot' for per-image tags; 'all' for both"),
      limit: limitArg(200, 2000, "Entries per list"),
      offset: offsetArg(),
    },
    async ({ platform, level, limit, offset }) => {
      const library = await fetchLibrary();
      const products = library.products.filter((p) => !platform || p.platform === platform);
      const group = (values: string[]) => {
        const { page, meta } = paginate(countTags(values), limit, offset);
        return { ...meta, tags: page };
      };

      const result: Record<string, unknown> = { platform };
      if (level !== "screenshot") {
        result.categories = group(products.flatMap((p) => p.category ?? []));
        result.styles = group(products.flatMap((p) => p.styles));
        result.product_tags = group(products.flatMap((p) => p.tags));
        if (library.source === "products") {
          result.note =
            "Categories and styles are not published yet; product_tags holds every product-level word.";
        }
      }
      if (level !== "product") {
        result.screenshot_tags = group(
          products.flatMap((p) => p.screenshots.flatMap((s) => s.tags))
        );
      }
      return json(result);
    }
  );

  // 7. search_screenshots_by_tags
  server.tool(
    "search_screenshots_by_tags",
    "Find individual SCREENSHOTS across all products: the right tool when you need a kind of screen or UI element (e.g. 'onboarding', 'empty state', 'checkout'). Search by tags, by words in titles and descriptions (query), or both; supply at least one. Narrow with category (what is conventional) or style (a look). Returns metadata and URLs — view the images with get_screenshots. list_tags with level='screenshot' shows the valid tags.",
    {
      tags: z.array(z.string()).optional().describe("Screenshot tags to search for"),
      query: z
        .string()
        .optional()
        .describe("Words that must all appear in the screenshot's title or description"),
      match: z.enum(["all", "any"]).default("any").describe("Match all tags or any tag"),
      category: categoryArg(),
      style: styleArg(),
      platform: platformEnum().optional().describe("Filter by platform"),
      limit: limitArg(20, 50, "Screenshots per page"),
      offset: offsetArg(),
    },
    async ({ tags, query, match, category, style, platform, limit, offset }) => {
      const needles = needlesOf(tags);
      const words = (query || "").toLowerCase().split(/\s+/).filter(Boolean);
      if (needles.length === 0 && words.length === 0) {
        return text("Provide at least one of: tags or query.");
      }

      const library = await fetchLibrary();
      const problem = taxonomyProblem(library, category, style);
      const matches: Array<{ product: Product; screenshot: Screenshot }> = [];
      for (const product of problem ? [] : library.products) {
        if (platform && product.platform !== platform) continue;
        if (!matchesTaxonomy(product, category, style)) continue;
        for (const screenshot of product.screenshots) {
          if (needles.length > 0 && !tagsMatch(needles, lower(screenshot.tags), match)) continue;
          if (words.length > 0) {
            const prose = `${screenshot.title ?? ""} ${screenshot.description ?? ""}`.toLowerCase();
            if (!words.every((w) => prose.includes(w))) continue;
          }
          matches.push({ product, screenshot });
        }
      }

      const { page, meta } = paginate(matches, limit, offset);
      let message: string | undefined;
      if (problem) {
        message = problem;
      } else if (words.length > 0 && library.source === "products") {
        message = "Titles and descriptions are not published yet, so query cannot match. Search by tags instead.";
      } else if (meta.total === 0) {
        message = "No screenshots found. Use list_tags with level='screenshot' to see available screenshot tags.";
      }

      const screenshots = page.map(({ product, screenshot }) => ({
          ...screenshotOut(library, product, screenshot),
          product_name: product.name,
          platform: product.platform,
          category: product.category,
          styles: product.styles.length > 0 ? product.styles : undefined,
          product_tags: product.tags,
          gallery_url: galleryUrl(library, product),
        }));

      return pageResult(
        { query_tags: tags ?? [], query, match, category, style },
        meta,
        "screenshots",
        screenshots,
        { message }
      );
    }
  );

  // 8. get_random_inspiration
  server.tool(
    "get_random_inspiration",
    "Random products, for open-ended exploration only. When you know what you need, use a search tool. Returns metadata and URLs — use get_product_screenshots to see images.",
    {
      count: z.number().int().min(1).max(10).default(5).describe("Number of random products"),
      platform: platformEnum().optional().describe("Filter by platform"),
      tags: z.array(z.string()).optional().describe("Optional tags to filter by before randomizing"),
    },
    async ({ count, platform, tags }) => {
      const library = await fetchLibrary();
      const needles = needlesOf(tags);
      const pool = library.products.filter(
        (p) =>
          (!platform || p.platform === platform) &&
          (needles.length === 0 || tagsMatch(needles, lower(productTags(p)), "any"))
      );

      // Fisher-Yates shuffle and take first `count`
      const shuffled = [...pool];
      for (let i = shuffled.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
      }
      const selected = shuffled.slice(0, count);

      return json({
        total: pool.length,
        count: selected.length,
        products: productsOut(library, selected),
      });
    }
  );
}
