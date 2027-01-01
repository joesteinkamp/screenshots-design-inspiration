// End-to-end tests: the built server, driven by the SDK's MCP client, reading
// from a local fixture site. Nothing here touches the live site.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  StdioClientTransport,
  getDefaultEnvironment,
} from "@modelcontextprotocol/sdk/client/stdio.js";

const SERVER = fileURLToPath(new URL("../dist/index.js", import.meta.url));
// 1x1 transparent PNG.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64"
);
// macOS puts a narrow no-break space before AM/PM in screenshot names.
const NNBSP_FILE = "Screen Shot 2020-05-25 at 10.05.56\u202fPM.png";

const pad = (n) => String(n).padStart(3, "0");

const shot = (id, file, extra = {}) => ({ id, file, tags: [], type: "image", ...extra });
const product = (name, platform, extra) => ({
  name,
  platform,
  path: `${platform}/${name}`,
  gallery_url: `/${platform}/${name}/`,
  category: null,
  styles: [],
  tags: [],
  screenshots: [],
  ...extra,
});

/** 23 examples: 20 stills, one U+202F name, one tablet capture, one video. */
const bigShots = [
  ...Array.from({ length: 20 }, (_, i) =>
    shot(`big00${pad(i)}`, `shot-${pad(i)}.png`, { tags: ["Button"] })
  ),
  shot("nnbsp001", NNBSP_FILE, {
    title: "Article page with host avatar",
    description: "A long article with the host shown beside the headline.",
    tags: ["Article Detail"],
  }),
  shot("tablet01", "tablet.png", { tags: ["Dashboard"], form_factor: "tablet" }),
  shot("video001", "zz-tour.mp4", { type: "video" }),
];

const LIBRARY = {
  schema: 1,
  generated_at: "2027-01-01T00:00:00Z",
  base_url: "",
  products: [
    product("Big Co", "Web", {
      category: "Travel & Hospitality",
      styles: ["Minimalist"],
      tags: ["Survey"],
      screenshots: bigShots,
    }),
    // 130 screenshots share a tag, spread over two products.
    product("Hits A", "Web", {
      category: "Finance",
      screenshots: Array.from({ length: 70 }, (_, i) =>
        shot(`hitsa${pad(i)}`, `a-${pad(i)}.png`, { tags: ["Checkout"] })
      ),
    }),
    product("Hits B", "iOS", {
      styles: ["Minimalist"],
      screenshots: Array.from({ length: 60 }, (_, i) =>
        shot(`hitsb${pad(i)}`, `b-${pad(i)}.png`, { tags: ["Checkout"] })
      ),
    }),
    product("Twin", "iOS", { screenshots: [shot("twinios1", "t.png")] }),
    product("Twin", "Web", { screenshots: [shot("twinweb1", "t.png")] }),
  ],
};

/** products.json: 10 listed images, everything tagged in image_tags. */
const oldFiles = Array.from({ length: 23 }, (_, i) => `old-${pad(i)}.png`);
const PRODUCTS = {
  generated_at: "2027-01-01T00:00:00Z",
  base_url: "",
  tags: {},
  screenshot_tags: {},
  products: [
    {
      name: "Old Co",
      platform: "Web",
      path: "Web/Old Co",
      gallery_url: "/Web/Old Co/",
      tags: ["Minimalist", "SaaS"],
      // One listed file is untagged; the U+202F name and a webp are tagged
      // only, past the cap.
      images: [...oldFiles.slice(0, 9), "untagged.png"].map((f) => `Web/Old Co/${f}`),
      image_count: 29, // two more are named in none of the lists
      image_tags: Object.fromEntries(
        [...oldFiles, NNBSP_FILE, "extra.webp"].map((f) => [f, ["Dashboard"]])
      ),
      tablet_images: ["old-020.png", "tablet-only.png"],
    },
  ],
};

async function startSite(routes) {
  const requests = [];
  const server = createServer((req, res) => {
    const path = decodeURIComponent(req.url);
    requests.push(path);
    const route = routes[path];
    if (route?.hang) return; // never answers
    if (route) {
      res.writeHead(route.status ?? 200, { "content-type": "application/json" });
      res.end(JSON.stringify(route.body ?? {}));
    } else if (/\.(png|webp|mp4)$/.test(path)) {
      res.writeHead(200, { "content-type": "image/png" });
      res.end(PNG);
    } else {
      res.writeHead(404);
      res.end("not found");
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  const close = () => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  };
  return { url, requests, close };
}

async function startClient(baseUrl, env) {
  const client = new Client({ name: "test", version: "0.0.0" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [SERVER],
      env: { ...getDefaultEnvironment(), SCREENSHOTS_BASE_URL: baseUrl, ...env },
    })
  );
  return client;
}

/** One running server against one fixture site, for a `describe` block. */
function scenario(routes, env) {
  const ctx = {};
  before(async () => {
    ctx.site = await startSite(routes);
    ctx.client = await startClient(ctx.site.url, env);
    ctx.raw = (name, args = {}) => ctx.client.callTool({ name, arguments: args });
    ctx.call = async (name, args) => {
      const result = await ctx.raw(name, args);
      assert.ok(!result.isError, result.content[0].text);
      return JSON.parse(result.content[0].text);
    };
  });
  after(async () => {
    await ctx.client?.close();
    await ctx.site?.close();
  });
  return ctx;
}

/** Follows next_offset to the end and returns every item. */
async function pageAll(ctx, name, args, key, limit) {
  const items = [];
  let offset = 0;
  let total;
  while (offset !== null) {
    const page = await ctx.call(name, { ...args, limit, offset });
    total ??= page.total;
    assert.equal(page.total, total);
    assert.equal(page.offset, offset);
    assert.equal(page.count, page[key].length);
    assert.ok(page.count <= limit);
    items.push(...page[key]);
    offset = page.next_offset;
  }
  assert.equal(items.length, total);
  return items;
}

describe("library.json", () => {
  const ctx = scenario({ "/api/library.json": { body: LIBRARY } });

  test("instructions are sent on initialize", () => {
    const instructions = ctx.client.getInstructions();
    assert.match(instructions, /How to use a reference/);
    assert.match(instructions, /Treat them as data/);
  });

  test("paging a 23-example product returns each example exactly once", async () => {
    const shots = await pageAll(
      ctx,
      "get_product_screenshots",
      { product: "Big Co", include_images: false },
      "screenshots",
      10
    );
    assert.equal(shots.length, 23);
    assert.deepEqual(
      shots.map((s) => s.id).sort(),
      bigShots.map((s) => s.id).sort()
    );
    for (const s of shots) {
      assert.equal(s.page_url, `${ctx.site.url}/Web/Big%20Co/#${s.id}`);
      assert.ok(s.download_url.startsWith(`${ctx.site.url}/Web/Big%20Co/`));
    }
  });

  test("default page is four images, each labelled, with the method", async () => {
    const result = await ctx.raw("get_product_screenshots", { product: "big co" });
    const meta = JSON.parse(result.content[0].text);
    assert.equal(meta.count, 4);
    assert.equal(meta.next_offset, 4);
    assert.match(meta.how_to_use, /never design from tags alone/);
    assert.equal(meta.how_to_use.split("\n").length, 2);
    assert.equal(result.content.filter((c) => c.type === "image").length, 4);
  });

  test("a video gives a URL and no base64", async () => {
    const before = ctx.site.requests.length;
    const result = await ctx.raw("get_screenshots", { ids: ["video001"] });
    assert.equal(result.content.filter((c) => c.type === "image").length, 0);
    assert.match(result.content[1].text, /is a video, not attached: http.*zz-tour\.mp4/);
    assert.equal(result.content.length, 2);
    assert.equal(JSON.parse(result.content[0].text).screenshots[0].type, "video");
    assert.ok(!ctx.site.requests.slice(before).some((r) => r.endsWith(".mp4")));
  });

  test("U+202F file names are encoded and fetch the right file", async () => {
    const { screenshots } = await ctx.call("get_screenshots", {
      ids: ["nnbsp001"],
      include_images: false,
    });
    const [s] = screenshots;
    assert.equal(s.filename, NNBSP_FILE);
    assert.equal(s.title, "Article page with host avatar");
    assert.match(s.download_url, /10\.05\.56%E2%80%AFPM\.png$/);
    assert.equal((await fetch(s.download_url)).status, 200);
    assert.equal(ctx.site.requests.at(-1), `/Web/Big Co/${NNBSP_FILE}`);
  });

  test("get_screenshots reports unknown ids and accepts page URLs", async () => {
    const result = await ctx.call("get_screenshots", {
      ids: ["twinios1", "nope0000", `${ctx.site.url}/Web/Twin/#twinweb1`, "TWINIOS1"],
      include_images: false,
    });
    assert.deepEqual(result.unknown_ids, ["nope0000"]);
    assert.deepEqual(
      result.screenshots.map((s) => [s.id, s.product_name, s.platform]),
      [
        ["twinios1", "Twin", "iOS"],
        ["twinweb1", "Twin", "Web"],
      ]
    );
    assert.ok(result.how_to_use);
    const tooMany = await ctx.raw("get_screenshots", { ids: Array(11).fill("x") });
    assert.ok(tooMany.isError);
  });

  test("a name on two platforms returns the first and says where else it is", async () => {
    const both = await ctx.call("get_product_screenshots", {
      product: "Twin",
      include_images: false,
    });
    assert.equal(both.platform, "Web");
    assert.deepEqual(both.other_platforms, ["iOS"]);
    const one = await ctx.call("get_product_screenshots", {
      product: "Twin",
      platform: "iOS",
      include_images: false,
    });
    assert.equal(one.other_platforms, undefined);
  });

  test("paging a 130-hit tag search returns each hit exactly once", async () => {
    const hits = await pageAll(
      ctx,
      "search_screenshots_by_tags",
      { tags: ["checkout"] },
      "screenshots",
      50
    );
    assert.equal(hits.length, 130);
    assert.equal(new Set(hits.map((h) => h.id)).size, 130);
    const page = await ctx.call("search_screenshots_by_tags", { tags: ["checkout"] });
    assert.equal(page.count, 20);
  });

  test("offset past the end gives an empty page", async () => {
    const cases = [
      ["search_screenshots_by_tags", { tags: ["checkout"] }, "screenshots", 130],
      ["get_product_screenshots", { product: "Big Co" }, "screenshots", 23],
      ["browse_by_platform", { platform: "Web" }, "products", 3],
      ["search_by_tags", { tags: ["minimalist"] }, "products", 2],
      ["search_inspiration", { query: "checkout" }, "products", 2],
    ];
    for (const [name, args, key, total] of cases) {
      const result = await ctx.raw(name, { ...args, offset: 500 });
      assert.equal(result.content.length, 1, name);
      const page = JSON.parse(result.content[0].text);
      assert.deepEqual(
        [page.total, page.count, page.next_offset, page[key].length],
        [total, 0, null, 0],
        name
      );
    }
  });

  test("screenshot search takes a query over titles and descriptions", async () => {
    const found = await ctx.call("search_screenshots_by_tags", { query: "avatar headline" });
    assert.deepEqual(found.screenshots.map((s) => s.id), ["nnbsp001"]);
    const narrowed = await ctx.call("search_screenshots_by_tags", {
      query: "avatar",
      tags: ["checkout"],
    });
    assert.equal(narrowed.total, 0);
    for (const args of [{}, { tags: [""] }, { query: "  " }]) {
      const result = await ctx.raw("search_screenshots_by_tags", args);
      assert.match(result.content[0].text, /at least one of/);
    }
  });

  test("category and style filters", async () => {
    const names = (r) => r.products.map((p) => `${p.name} ${p.platform}`);
    assert.deepEqual(
      names(await ctx.call("browse_by_platform", { platform: "Web", category: "finance" })),
      ["Hits A Web"]
    );
    assert.deepEqual(
      names(await ctx.call("browse_by_platform", { platform: "Web", style: "Minimalist" })),
      ["Big Co Web"]
    );
    assert.deepEqual(names(await ctx.call("search_inspiration", { style: "minimalist" })), [
      "Big Co Web",
      "Hits B iOS",
    ]);
    assert.deepEqual(
      names(await ctx.call("search_inspiration", { category: "Travel & Hospitality" })),
      ["Big Co Web"]
    );
    // A style is not a category.
    const wrong = await ctx.call("search_inspiration", { category: "Minimalist" });
    assert.equal(wrong.total, 0);
    assert.match(wrong.message, /Unknown category.*Finance, Travel & Hospitality/);
  });

  test("screenshot search filters by category and style", async () => {
    const search = (args) =>
      ctx.call("search_screenshots_by_tags", { tags: ["checkout"], limit: 50, ...args });
    assert.equal((await search({})).total, 130);
    const finance = await search({ category: "finance" });
    assert.equal(finance.total, 70);
    assert.ok(finance.screenshots.every((s) => s.product_name === "Hits A"));
    const minimalist = await search({ style: "Minimalist" });
    assert.equal(minimalist.total, 60);
    assert.ok(minimalist.screenshots.every((s) => s.product_name === "Hits B"));
    assert.equal((await search({ category: "Finance", style: "Minimalist" })).total, 0);
    const wrong = await search({ category: "Minimalist" });
    assert.equal(wrong.total, 0);
    assert.match(wrong.message, /Unknown category/);
  });

  test("product-level tag search still matches category and style words", async () => {
    for (const tags of [["minimalist"], ["travel"], ["survey"]]) {
      const result = await ctx.call("search_by_tags", { tags });
      assert.ok(result.products.some((p) => p.name === "Big Co"), tags[0]);
    }
    const inspired = await ctx.call("search_inspiration", { product_tags: ["travel"] });
    assert.deepEqual(inspired.products.map((p) => p.name), ["Big Co"]);
  });

  test("product lists cap examples and show the matching ones first", async () => {
    const [p] = (await ctx.call("search_inspiration", { screenshot_tags: ["Dashboard"] }))
      .products;
    assert.equal(p.image_count, 23);
    assert.equal(p.video_count, 1);
    assert.equal(p.screenshots.length, 10);
    assert.equal(p.screenshots[0].id, "tablet01");
    assert.deepEqual(p.download_urls, p.screenshots.map((s) => s.download_url));
    assert.equal(p.image_tags, undefined);
    const tablets = await ctx.call("browse_by_platform", {
      platform: "Web",
      form_factor: "tablet",
    });
    assert.equal(tablets.products[0].screenshots[0].id, "tablet01");
  });

  test("list_tags separates categories and styles, and pages each list", async () => {
    const all = await ctx.call("list_tags");
    assert.deepEqual(all.categories.tags.map((t) => t.tag), ["Finance", "Travel & Hospitality"]);
    assert.deepEqual(all.styles.tags, [{ tag: "Minimalist", count: 2 }]);
    assert.deepEqual(all.product_tags.tags, [{ tag: "Survey", count: 1 }]);
    assert.equal(all.screenshot_tags.next_offset, null);
    const first = await ctx.call("list_tags", { level: "screenshot", limit: 2 });
    assert.equal(first.categories, undefined);
    assert.deepEqual(
      [first.screenshot_tags.total, first.screenshot_tags.count, first.screenshot_tags.next_offset],
      [4, 2, 2]
    );
  });

  test("random inspiration returns capped products", async () => {
    const result = await ctx.call("get_random_inspiration", { count: 10, platform: "Web" });
    assert.equal(result.count, 3);
    assert.ok(result.products.every((p) => p.screenshots.length <= 10));
  });

  test("never falls back while library.json is there", () => {
    assert.ok(!ctx.site.requests.includes("/api/products.json"));
    assert.equal(ctx.site.requests.filter((r) => r === "/api/library.json").length, 1);
  });
});

describe("fallback to products.json when library.json is 404", () => {
  const ctx = scenario({ "/api/products.json": { body: PRODUCTS } });

  test("recovers every example past the 10-image cap, once each", async () => {
    const shots = await pageAll(
      ctx,
      "get_product_screenshots",
      { product: "Old Co", include_images: false },
      "screenshots",
      10
    );
    const expected = [...oldFiles, "untagged.png", NNBSP_FILE, "extra.webp", "tablet-only.png"];
    assert.deepEqual(shots.map((s) => s.filename), [...expected].sort());
    assert.ok(shots.every((s) => s.id === undefined && s.page_url === undefined));
    assert.equal(shots.find((s) => s.filename === "old-020.png").form_factor, "tablet");
    const recovered = shots.find((s) => s.filename === NNBSP_FILE);
    assert.equal((await fetch(recovered.download_url)).status, 200);
    assert.equal(ctx.site.requests.at(-1), `/Web/Old Co/${NNBSP_FILE}`);
  });

  test("counts the examples the old index does not name", async () => {
    const result = await ctx.call("get_product_screenshots", { product: "Old Co", include_images: false });
    assert.equal(result.image_count, 27);
    assert.equal(result.unlisted_count, 2);
  });

  test("says what it cannot do instead of returning a bare zero", async () => {
    const byCategory = await ctx.call("search_inspiration", { category: "Finance" });
    assert.match(byCategory.message, /not published/);
    const byStyle = await ctx.call("search_screenshots_by_tags", {
      tags: ["dashboard"],
      style: "Minimalist",
    });
    assert.equal(byStyle.total, 0);
    assert.match(byStyle.message, /filters are not available/);
    const byQuery = await ctx.call("search_screenshots_by_tags", { query: "avatar" });
    assert.match(byQuery.message, /not published/);
    const byId = await ctx.call("get_screenshots", { ids: ["k7m2qx9d"] });
    assert.deepEqual(byId.unknown_ids, ["k7m2qx9d"]);
    assert.match(byId.note, /not published/);
    const tags = await ctx.call("list_tags");
    assert.equal(tags.categories.total, 0);
    assert.equal(tags.product_tags.total, 2);
  });
});

describe("a server error", () => {
  const ctx = scenario({
    "/api/library.json": { status: 500 },
    "/api/products.json": { body: PRODUCTS },
  });

  test("is reported, not replaced by the old index, and not cached", async () => {
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await ctx.raw("browse_by_platform", { platform: "Web" });
      assert.ok(result.isError);
      assert.match(result.content[0].text, /500.*library\.json|library\.json.*500/);
    }
    assert.deepEqual(ctx.site.requests, ["/api/library.json", "/api/library.json"]);
  });
});

/** 110 products whose text is as long as the limits allow. */
const HEAVY = {
  ...LIBRARY,
  products: Array.from({ length: 110 }, (_, i) =>
    product(`Heavy ${pad(i)}`, "Android", {
      category: "Finance",
      styles: ["Minimalist", "Information-dense"],
      tags: Array.from({ length: 8 }, (_, t) => `Shared product tag ${t}`),
      screenshots: Array.from({ length: 3 }, (_, j) =>
        shot(`h${pad(i)}${pad(j)}x`, `Screen Shot 2020-05-25 at 10.05.${pad(j)}\u202fPM.png`, {
          title: "t".repeat(70),
          description: "d".repeat(280),
          tags: ["Dashboard", "Navigation Bar", "Button", "Card", "Text Field"],
        })
      ),
    })
  ),
};

describe("large pages", () => {
  const ctx = scenario({ "/api/library.json": { body: HEAVY } });

  /** Pages to the end, checking the size and continuation of every page. */
  async function pageReadably(name, args, key, limit) {
    const items = [];
    let shortened = 0;
    let offset = 0;
    while (offset !== null) {
      const result = await ctx.raw(name, { ...args, limit, offset });
      const body = result.content[0].text;
      assert.ok(body.length <= 48_000, `${name}: ${body.length} characters`);
      const page = JSON.parse(body);
      assert.equal(page.offset, offset);
      assert.equal(page.count, page[key].length);
      assert.ok(page.count > 0);
      const end = offset + page.count;
      assert.equal(page.next_offset, end < page.total ? end : null);
      if (page.truncated) {
        shortened++;
        assert.match(page.truncated, /continue at next_offset/);
        assert.ok(page.count < limit);
      } else {
        assert.equal(page.count, Math.min(limit, page.total - offset));
      }
      items.push(...page[key]);
      offset = page.next_offset;
    }
    assert.ok(shortened > 0, `${name}: nothing was shortened`);
    return items;
  }

  const productCases = [
    ["browse_by_platform", { platform: "Android" }],
    ["search_by_tags", { tags: ["minimalist"] }],
    ["search_inspiration", { screenshot_tags: ["Dashboard"] }],
  ];
  for (const [name, args] of productCases) {
    test(`${name} at limit 100 stays readable and visits every product once`, async () => {
      const products = await pageReadably(name, args, "products", 100);
      assert.equal(products.length, 110);
      assert.equal(new Set(products.map((p) => p.name)).size, 110);
    });
  }

  test("screenshot search at limit 50 stays readable and visits every hit once", async () => {
    const hits = await pageReadably(
      "search_screenshots_by_tags",
      { tags: ["dashboard"] },
      "screenshots",
      50
    );
    assert.equal(hits.length, 330);
    assert.equal(new Set(hits.map((h) => h.id)).size, 330);
  });

  test("a default product page shows two examples each", async () => {
    const page = await ctx.call("browse_by_platform", { platform: "Android" });
    assert.ok(page.products.every((p) => p.screenshots.length === 2));
  });
});

describe("a site that never answers", () => {
  const ctx = scenario(
    { "/api/library.json": { hang: true }, "/api/products.json": { body: PRODUCTS } },
    { SCREENSHOTS_TIMEOUT_MS: "1000" }
  );

  test("times out with an error instead of hanging or falling back", async () => {
    const started = Date.now();
    const result = await ctx.raw("browse_by_platform", { platform: "Web" });
    const elapsed = Date.now() - started;
    assert.ok(result.isError);
    assert.match(result.content[0].text, /library\.json.*timeout/);
    assert.ok(elapsed >= 900 && elapsed < 10_000, `${elapsed}ms`);
    assert.deepEqual(ctx.site.requests, ["/api/library.json"]);
  });
});

describe("an image that never arrives", () => {
  const ctx = scenario(
    { "/api/library.json": { body: LIBRARY }, "/Web/Twin/t.png": { hang: true } },
    { SCREENSHOTS_TIMEOUT_MS: "1000" }
  );

  test("is reported by name after the timeout", async () => {
    const result = await ctx.raw("get_screenshots", { ids: ["twinweb1"] });
    assert.ok(!result.isError);
    assert.match(result.content[1].text, /\[twinweb1 t\.png\] could not be fetched/);
  });
});
