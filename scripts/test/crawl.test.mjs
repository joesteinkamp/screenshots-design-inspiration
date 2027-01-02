import assert from "node:assert/strict";
import { test } from "node:test";
import { mergeCandidates, pick, productKey } from "../lib/candidates.mjs";
import { isRecent, parseFeed } from "../sources/producthunt.mjs";
import { QUERY, fetchCandidates, parsePosts } from "../sources/x.mjs";

const ph = (slug) => `https://www.producthunt.com/products/${slug}`;

test("products on a shared site are told apart", () => {
  assert.notEqual(productKey(ph("one")), productKey(ph("two")));
  assert.equal(productKey(ph("one") + "?utm_source=x"), productKey(ph("one")));
  assert.notEqual(productKey("https://a.vercel.app"), productKey("https://b.vercel.app"));
  assert.notEqual(productKey("https://foo.co.uk"), productKey("https://bar.co.uk"));
  assert.equal(productKey("https://app.foo.com/x"), productKey("https://foo.com"));
  const raw = Array.from({ length: 50 }, (_, i) => ({ name: `Product ${i}`, url: ph(`p-${i}`), source: "Product Hunt" }));
  assert.equal(mergeCandidates(raw).length, 50);
  // State saved by the old crawler must not block the whole site.
  assert.equal(mergeCandidates(raw, { seen: { names: [], domains: ["producthunt.com"] } }).length, 50);
});

test("known products are dropped and repeats folded together", () => {
  const raw = [{ name: "Foo", url: ph("foo"), source: "Product Hunt" }, { name: "Foo.ai", url: "https://foo.ai", source: "X", tagline: "t" },
    { name: "Bar", url: "https://bar.com", source: "X" }, { name: "Old", url: "https://old.com", source: "X" }, { name: "Bad", url: "javascript:alert(1)", source: "X" }];
  const out = mergeCandidates(raw, { existing: new Set(["bar"]), seen: { names: [], domains: ["old.com"] } });
  assert.deepEqual(out.map((c) => [c.name, c.sources]), [["Foo", ["Product Hunt", "X"]]]);
});

test("same name on two sites of their own stays two products", () => {
  const raw = [{ name: "Memo", url: "https://memo.app", source: "Hacker News" }, { name: "Memo", url: "https://getmemo.com", source: "YC" }];
  assert.deepEqual(mergeCandidates(raw).map((c) => [c.url, c.sources]), [["https://memo.app", ["Hacker News"]], ["https://getmemo.com", ["YC"]]]);
});

test("app store links keep their id and take the store's title", () => {
  const link = (url, title) => ({ public_metrics: { like_count: 1 }, entities: { urls: [{ expanded_url: url, title }] } });
  const play = "https://play.google.com/store/apps/details";
  assert.deepEqual(parsePosts({ data: [link(`${play}?id=com.acme.notes&hl=en`, "Acme Notes - Apps on Google Play"), link(play, "Google Play"),
    link("https://apps.apple.com/us/app/orbit/id123", "\u200eOrbit: Daily Planner on the App Store"), link("https://apps.apple.com/us/app/id9")] }).map((c) => [c.name, c.url]),
    [["Acme Notes", `${play}?id=com.acme.notes`], ["Orbit", "https://apps.apple.com/us/app/orbit/id123"]]);
  assert.equal(productKey(play), "");
  assert.notEqual(productKey("https://huggingface.co/spaces/bob/a"), productKey("https://huggingface.co/spaces/bob/b"));
  assert.notEqual(productKey("https://a.workers.dev"), productKey("https://b.workers.dev"));
});

test("no source crowds out the rest, and overlaps come first", () => {
  const many = (feed, n) => Array.from({ length: n }, (_, i) => ({ name: feed + i, feed, sources: [feed] }));
  const both = { name: "both", feed: "yc", sources: ["yc", "x"] };
  const got = pick([...many("yc", 100), ...many("producthunt", 50), both], 13, { producthunt: 3 });
  assert.equal(got.length, 13);
  assert.equal(got[0].name, "both");
  assert.equal(got.filter((c) => c.feed === "producthunt").length, 9);
  assert.equal(pick(many("yc", 2), 10).length, 2);
});

test("Product Hunt taglines are plain text", () => {
  const [item] = parseFeed(`<feed><entry><title>Skope</title><published>2026-12-31T00:56:40-08:00</published><link rel="alternate" href="${ph("skope-4")}"/>
    <content type="html">&lt;p&gt; Taste &amp;amp; design &lt;/p&gt; &lt;p&gt;&lt;a href="x"&gt;Discussion&lt;/a&gt;&lt;/p&gt;</content></entry></feed>`);
  assert.deepEqual(item, { name: "Skope", published: "2026-12-31T00:56:40-08:00", url: ph("skope-4"), tagline: "Taste & design" });
  assert.equal(isRecent(item, Date.parse("2027-02-01")), true); // pages are often made weeks before launch
  assert.equal(isRecent(item, Date.parse("2027-03-02")), false);
  assert.equal(isRecent({ published: "" }), true);
});

test("X posts become products, most liked first, with no post content kept", () => {
  const post = (likes, ...urls) => ({ id: "1", text: "SECRET POST TEXT", author_id: "9", public_metrics: { like_count: likes }, entities: { urls } });
  const out = parsePosts({ data: [
    post(200, { expanded_url: "https://acme.com/?ref=x", title: "Acme | Plan better" }, { expanded_url: "https://acme.com/pricing" }),
    post(900, { expanded_url: "https://www.producthunt.com/posts/orbit-notes-2", title: "Product Hunt" }),
    post(5000, { expanded_url: "https://x.com/a/status/1/photo/1" }, { expanded_url: "https://youtu.be/abc" }),
    post(800, { expanded_url: "https://t.co/z", unwound_url: "https://acme.com/launch" }),
    post(300, { expanded_url: "not a url" }), { id: "2" }] });
  assert.deepEqual(out.map((c) => [c.name, c.url]), [["Acme", "https://acme.com"], ["orbit notes", "https://www.producthunt.com/posts/orbit-notes-2"]]);
  assert.doesNotMatch(JSON.stringify(out), /SECRET|likes|author/);
  assert.deepEqual(parsePosts({ meta: { result_count: 0 } }), []);
});

test("X is skipped without a token, and makes one capped request with one", async (t) => {
  const calls = [], real = globalThis.fetch, old = process.env.X_BEARER_TOKEN;
  globalThis.fetch = async (url, o) => { calls.push([new URL(url), o]); return new Response('{"data":[]}'); };
  t.after(() => { globalThis.fetch = real; if (old === undefined) delete process.env.X_BEARER_TOKEN; else process.env.X_BEARER_TOKEN = old; });
  delete process.env.X_BEARER_TOKEN;
  assert.equal(await fetchCandidates(), null);
  assert.equal(calls.length, 0);
  process.env.X_BEARER_TOKEN = "fake";
  await fetchCandidates();
  assert.equal(calls.length, 1);
  process.env.X_BEARER_TOKEN = "se\ncret";
  await assert.rejects(fetchCandidates(), (e) => !/cret/.test(e.message));
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0].searchParams.get("max_results"), "100");
  assert.equal(calls[0][1].headers.Authorization, "Bearer fake");
  assert.ok(QUERY.length <= 512);
  assert.doesNotMatch(QUERY, /min_faves/); // rejected by this API
});
