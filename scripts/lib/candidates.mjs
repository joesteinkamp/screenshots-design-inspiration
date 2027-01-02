// Pure helpers for the product crawler: identity, merging and choosing.

// Company/legal suffixes and TLD-ish fragments stripped when normalizing a
// name for dedupe. Keeps "Foo, Inc." and "Foo.io" from looking distinct.
const NAME_NOISE = /\b(inc|llc|ltd|co|corp|the)\b|\.(io|com|app|ai|dev|co|xyz|so|sh)\b/gi;

// Hosts where one domain serves many products. The path names the product.
// Treating these as one product once dropped 49 of Product Hunt's 50 entries.
const SHARED_BY_PATH = /^(producthunt\.com|github\.com|gitlab\.com|codeberg\.org|apps\.apple\.com|play\.google\.com|chromewebstore\.google\.com|huggingface\.co|testflight\.apple\.com)$/;
// Hosts where each subdomain is its own product.
const SHARED_BY_SUBDOMAIN = /\.(github\.io|workers\.dev|itch\.io|up\.railway\.app|gitlab\.io|vercel\.app|netlify\.app|pages\.dev|web\.app|firebaseapp\.com|herokuapp\.com|fly\.dev|onrender\.com|replit\.app|lovable\.app|framer\.(website|app)|webflow\.io|notion\.site|substack\.com|streamlit\.app|hf\.space)$/;

export function normalizeName(name) {
  return String(name || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(NAME_NOISE, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** What makes a URL "the same product": a domain, or a path on a shared host. */
export function productKey(url) {
  let u;
  try { u = new URL(url); } catch { return ""; }
  const host = u.hostname.replace(/^www\./, "").toLowerCase();
  if (SHARED_BY_PATH.test(host)) {
    if (host === "play.google.com") return u.searchParams.get("id") ? `${host}/${u.searchParams.get("id").toLowerCase()}` : "";
    const parts = u.pathname.split("/").filter(Boolean);
    const id = host === "apps.apple.com" ? parts.find((p) => /^id\d+$/.test(p)) : parts.slice(0, /^(spaces|datasets)$/.test(parts[0]) ? 3 : 2).join("/");
    return id ? `${host}/${id.toLowerCase()}` : "";
  }
  if (SHARED_BY_SUBDOMAIN.test(host)) return host;
  const labels = host.split(".");
  const keep = /^(co|com|org|net|ac|gov)$/.test(labels.at(-2)) && labels.at(-1).length === 2 ? 3 : 2;
  return labels.slice(-keep).join(".");
}

/**
 * Drops known products and folds repeats together. A product found by several
 * sources keeps its first row and lists them all: that overlap is a good sign.
 */
export function mergeCandidates(raw, { existing = new Set(), seen = { names: [], domains: [] } } = {}) {
  const seenNames = new Set(seen.names), seenKeys = new Set(seen.domains);
  const byName = new Map(), byKey = new Map(), out = [];
  for (const c of raw) {
    if (!c.name || !/^https?:\/\//i.test(c.url || "")) continue;
    const name = normalizeName(c.name), key = productKey(c.url);
    if (!name || existing.has(name) || seenNames.has(name) || (key && seenKeys.has(key))) continue;
    let same = (key && byKey.get(key)) || byName.get(name);
    // One name, two sites of their own: different products. A Product Hunt page
    // is only a listing, so there the name is all we have to go on.
    if (same && productKey(same.url) !== key && byKey.get(key) !== same && ![same.url, c.url].some((x) => productKey(x).startsWith("producthunt.com/"))) same = null;
    if (same) {
      if (!same.sources.includes(c.source)) same.sources.push(c.source);
      same.tagline ||= c.tagline;
      if (key) byKey.set(key, same);
      continue;
    }
    const item = { ...c, sources: [c.source] };
    if (!byName.has(name)) byName.set(name, item);
    if (key) byKey.set(key, item);
    out.push(item);
  }
  return out;
}

/**
 * Fills the list a few from each source at a time, so a long source cannot
 * crowd out the rest. Products found by several sources go first.
 */
export function pick(items, limit, weights = {}) {
  const chosen = items.filter((c) => c.sources.length > 1).slice(0, limit);
  const queues = new Map();
  for (const c of items) if (c.sources.length === 1) queues.set(c.feed, [...(queues.get(c.feed) || []), c]);
  while (chosen.length < limit && [...queues.values()].some((q) => q.length))
    for (const [feed, q] of queues) chosen.push(...q.splice(0, Math.min(weights[feed] || 1, limit - chosen.length)));
  return chosen;
}
