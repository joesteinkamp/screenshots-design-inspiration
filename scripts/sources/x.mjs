// X adapter: products linked from popular launch posts in the last 7 days.
//
// Uses the official API (GET /2/tweets/search/recent), never the website. It
// is PAID: about $0.005 per post returned. Each run makes one request for at
// most MAX_POSTS posts, so a run costs at most about $0.50. Without
// X_BEARER_TOKEN it does nothing. Also set a spending limit in X's console.
//
// X's policy restricts republishing posts, so none of the post text, author or
// counts are kept: only the product's name and address.
// https://docs.x.com/x-api/posts/search/introduction

import { fetchJson, clean } from "./util.mjs";
import { productKey } from "../lib/candidates.mjs";

const ENDPOINT = "https://api.x.com/2/tweets/search/recent";
const MAX_POSTS = 100;
const MIN_LIKES = 100;
export const QUERY =
  `("just launched" OR "we launched" OR "now live" OR "introducing" OR "is now available" OR "launching today" OR url:"producthunt.com") ` +
  `has:links lang:en -is:retweet -is:reply min_likes:${MIN_LIKES}`;

// Links that are about a product, not the product itself.
const NOT_PRODUCTS =
  /(^|\.)(x\.com|twitter\.com|t\.co|youtube\.com|youtu\.be|instagram\.com|tiktok\.com|facebook\.com|linkedin\.com|reddit\.com|threads\.(net|com)|bsky\.app|twitch\.tv|discord\.(gg|com)|t\.me|medium\.com|substack\.com|patreon\.com|kickstarter\.com|gofundme\.com|amazon\.[a-z.]+|ebay\.com|etsy\.com|spotify\.com|music\.apple\.com|steampowered\.com|nytimes\.com|techcrunch\.com|theverge\.com|bloomberg\.com|reuters\.com|cnbc\.com|forbes\.com|wikipedia\.org|arxiv\.org|linktr\.ee|bit\.ly|lnkd\.in|forms\.gle|docs\.google\.com|opensea\.io|pump\.fun|dexscreener\.com)$/i;

const STORES = /^(play\.google\.com|apps\.apple\.com|testflight\.apple\.com|chromewebstore\.google\.com)$/;

function nameFrom(title, url) {
  const u = new URL(url);
  if (/(^|\.)producthunt\.com$/.test(u.hostname)) {
    const slug = u.pathname.match(/^\/(?:products|posts)\/([^/]+)/)?.[1];
    if (!slug) return "";
    const fromTitle = clean(title).split(/\s*[:|–—]\s+|\s+-\s+/)[0];
    return fromTitle && !/^product hunt$/i.test(fromTitle) ? fromTitle : slug.replace(/-\d+$/, "").replace(/-/g, " ");
  }
  const host = u.hostname.replace(/^www\./, "");
  if (STORES.test(host)) // the address holds only an id, so without a title there is no name
    return clean(title).replace(/\u200e/g, "").split(/\s+[-–—|]\s+|:\s+|\s+on the App\s+Store/)[0].replace(/^(Google Play|App\s+Store)$/i, "").trim();
  const key = productKey(url);
  const word = (key.includes("/") ? key.split("/").pop() : key === host ? host.split(".")[0] : key.split(".")[0]).replace(/[^a-z0-9]/gi, "");
  // Page titles read "Name - tagline" or "Tagline | Name": use the part that matches the address.
  const parts = clean(title).split(/\s+[-|–—·•]\s+|:\s+|\s*\|\s*/).filter(Boolean);
  const match = parts.find((p) => p.length <= 40 && p.toLowerCase().replace(/[^a-z0-9]/g, "") === word.toLowerCase());
  return match || word.charAt(0).toUpperCase() + word.slice(1);
}

/** Turns an API reply into candidates, most-liked product first. */
export function parsePosts(data) {
  const found = new Map();
  for (const post of Array.isArray(data?.data) ? data.data : []) {
    const likes = post.public_metrics?.like_count || 0;
    const inPost = new Set();
    for (const link of post.entities?.urls || []) {
      let u;
      try { u = new URL(link.unwound_url || link.expanded_url); } catch { continue; }
      if (!/^https?:$/.test(u.protocol) || NOT_PRODUCTS.test(u.hostname)) continue;
      const key = productKey(u.href), name = key && nameFrom(link.title, u.href);
      if (!name || inPost.has(key)) continue; // one post counts once per product
      inPost.add(key);
      const shared = key.includes("/");
      const item = found.get(key) || { name, url: shared ? u.origin + u.pathname + (u.hostname === "play.google.com" ? `?id=${encodeURIComponent(u.searchParams.get("id"))}` : "") : u.origin, likes: 0 };
      item.likes += likes;
      found.set(key, item);
    }
  }
  return [...found.values()].sort((a, b) => b.likes - a.likes)
    .map(({ name, url }) => ({ name, url, source: "X", tagline: "" }));
}

export async function fetchCandidates() {
  const token = process.env.X_BEARER_TOKEN?.trim();
  if (!token) {
    console.log("  – x: skipped, X_BEARER_TOKEN is not set");
    return null;
  }
  if (/[^\x21-\x7e]/.test(token)) throw new Error("X_BEARER_TOKEN is malformed"); // fetch would print it
  const params = new URLSearchParams({
    query: QUERY, max_results: String(MAX_POSTS), sort_order: "relevancy", "tweet.fields": "entities,public_metrics",
  });
  return parsePosts(await fetchJson(`${ENDPOINT}?${params}`, { headers: { Authorization: `Bearer ${token}` } }));
}
