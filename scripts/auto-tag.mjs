#!/usr/bin/env node

/**
 * auto-tag.mjs
 *
 * Tags individual screenshots using a vision model. Each image is analysed
 * on its own and gets its own tags, title and description, stored in the
 * product's gallery.json record. A write run syncs the records first (see
 * scripts/sync-records.mjs), so only sync ever assigns ids.
 *
 * Two backends are supported:
 *   - `gemini`  Google Gemini Vision API (needs GEMINI_API_KEY)
 *   - `local`   Local Qwen3.5-4B via llama.cpp's llama-server (no API key,
 *               talks to an OpenAI-compatible /v1/chat/completions endpoint)
 *
 * If --backend is not supplied, `local` is used when LOCAL_TAGGER_URL is set
 * (or http://127.0.0.1:8080 is reachable), otherwise `gemini`.
 *
 * Usage:
 *   node scripts/auto-tag.mjs                     # tag only untagged screenshots
 *   node scripts/auto-tag.mjs --all               # re-tag every screenshot
 *   node scripts/auto-tag.mjs --dry-run           # preview without writing
 *   node scripts/auto-tag.mjs --product "Web/Airbnb"
 *   node scripts/auto-tag.mjs --backend local     # force local backend
 *   node scripts/auto-tag.mjs --backend gemini    # force Gemini backend
 *   node scripts/auto-tag.mjs --local-url http://127.0.0.1:8080
 *   node scripts/auto-tag.mjs --max-minutes 45    # stop cleanly after 45 min
 *   node scripts/auto-tag.mjs --concurrency 4     # parallel requests (GPU)
 *   node scripts/auto-tag.mjs --count-untagged    # report backlog, tag nothing
 *
 * On a CPU-only CI runner a vision model is slow per screenshot, so a full
 * pass over a large backlog cannot finish inside a job's time limit. Use
 * --max-minutes: the run stops at the deadline having already written every
 * product it completed, and the next run resumes with whatever is still
 * untagged. Progress is durable, so the backlog drains across several runs
 * instead of being lost to a timeout.
 */

import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import { loadPlatforms } from "./lib/platforms.mjs";
import {
  DESCRIPTION_MAX_CHARS,
  TITLE_MAX_CHARS,
  captionProblems,
  listExampleFiles,
  loadRecord,
  saveRecord,
} from "./lib/records.mjs";
import { applySync, planSync } from "./lib/sync.mjs";

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp"]);
const MAX_IMAGE_SIZE_BYTES = 20 * 1024 * 1024; // 20 MB per image
const GEMINI_MODEL = "gemini-2.5-flash";
const LOCAL_DEFAULT_URL = process.env.LOCAL_TAGGER_URL || "http://127.0.0.1:8080";
const MAX_RETRIES = 4;
const RETRY_BASE_DELAY_MS = 2000; // exponential backoff: 2s, 4s, 8s, 16s
const TAXONOMY_CSV = "screenshot_tags.csv";
// Downscale images before sending to the local model so the vision encoder
// produces fewer tokens per image. 1024px max on the long edge is plenty for
// identifying UI elements and screen types, and roughly halves embedding
// time versus 1440–1920px native screenshots. Original files are never modified.
const LOCAL_IMAGE_MAX_DIM = parseInt(process.env.LOCAL_IMAGE_MAX_DIM || "1024", 10);

const MIME_TYPES = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function parseArgs() {
  const args = process.argv.slice(2);
  const flags = {
    all: false,
    dryRun: false,
    product: null,
    limit: 20,
    backend: null,
    localUrl: LOCAL_DEFAULT_URL,
    maxMinutes: null,
    concurrency: null,
    countUntagged: false,
  };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--all") flags.all = true;
    else if (args[i] === "--skip-valid-vocab") flags.skipValidVocab = true;
    else if (args[i] === "--count-untagged") flags.countUntagged = true;
    else if (args[i] === "--dry-run") flags.dryRun = true;
    else if (args[i] === "--product" && args[i + 1]) flags.product = args[++i];
    else if (args[i] === "--limit" && args[i + 1]) flags.limit = parseInt(args[++i], 10);
    else if (args[i] === "--no-limit") flags.limit = Infinity;
    else if (args[i] === "--max-minutes" && args[i + 1]) flags.maxMinutes = parseFloat(args[++i]);
    else if (args[i] === "--concurrency" && args[i + 1]) flags.concurrency = parseInt(args[++i], 10);
    else if (args[i] === "--backend" && args[i + 1]) flags.backend = args[++i];
    else if (args[i] === "--local-url" && args[i + 1]) flags.localUrl = args[++i];
  }
  if (flags.maxMinutes !== null && (!Number.isFinite(flags.maxMinutes) || flags.maxMinutes <= 0)) {
    throw new Error("--max-minutes expects a positive number of minutes.");
  }
  if (flags.concurrency !== null && (!Number.isInteger(flags.concurrency) || flags.concurrency < 1)) {
    throw new Error("--concurrency expects a positive integer.");
  }
  return flags;
}

function repoRoot() {
  return path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
}

// Stills only: videos have records but are never sent to the model.
function listImages(productDir) {
  return listExampleFiles(productDir).filter((f) =>
    IMAGE_EXTENSIONS.has(path.extname(f).toLowerCase())
  );
}

// Every gallery folder across every platform, or just the one named by
// --product. Shared by the tagging loop and --count-untagged so the two can
// never disagree about what "the backlog" means.
function collectProducts(root, flags) {
  if (flags.product) {
    const parts = flags.product.split("/");
    return [{
      platform: parts[0],
      name: parts.slice(1).join("/"),
      dir: path.join(root, flags.product),
    }];
  }
  const products = [];
  for (const platform of loadPlatforms(root)) {
    const platformDir = path.join(root, platform);
    if (!fs.existsSync(platformDir)) continue;
    for (const entry of fs.readdirSync(platformDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      products.push({
        platform,
        name: entry.name,
        dir: path.join(platformDir, entry.name),
      });
    }
  }
  return products;
}

// Which of a product's screenshots this run should send to the model.
function selectImagesToTag(images, existingTagsMap, taxonomy, flags) {
  if (flags.all) return images;
  if (flags.skipValidVocab) {
    return images.filter((img) => {
      const tags = existingTagsMap[img];
      return !(
        Array.isArray(tags) && tags.length > 0 && tags.every((t) => taxonomy.allowed.has(t))
      );
    });
  }
  return images.filter((img) => !existingTagsMap[img] || existingTagsMap[img].length === 0);
}

// Tags on record, plus any an old-style tags.json still holds for sync to absorb.
function readTagsMap(productDir) {
  const tagsMap = {};
  const legacy = path.join(productDir, "tags.json");
  if (fs.existsSync(legacy)) {
    try {
      Object.assign(tagsMap, JSON.parse(fs.readFileSync(legacy, "utf-8")));
    } catch {
      // Sync reports the malformed file.
    }
  }
  for (const entry of loadRecord(productDir)?.record.screenshots ?? []) {
    if (entry.tags?.length) tagsMap[entry.file] = entry.tags;
  }
  return tagsMap;
}

// A record that cannot be read is skipped, not treated as wholly untagged.
function tryReadTagsMap(productDir) {
  try {
    return readTagsMap(productDir);
  } catch (err) {
    console.error(`    ✗ ${err.message}`);
    return null;
  }
}

function aggregateTags(tagsMap) {
  const all = new Set();
  for (const tags of Object.values(tagsMap)) {
    for (const t of tags) all.add(t);
  }
  return [...all].sort();
}

function saveResults(productDir, results) {
  const { record } = loadRecord(productDir);
  for (const entry of record.screenshots) {
    const result = results.get(entry.file);
    if (!result) continue;
    entry.tags = result.tags;
    // Never replace a caption: it may have been written or corrected by hand.
    if (!entry.title && result.title) entry.title = result.title;
    if (!entry.description && result.description) entry.description = result.description;
  }
  saveRecord(productDir, record);
}

function readImageBase64(imagePath) {
  const stats = fs.statSync(imagePath);
  if (stats.size > MAX_IMAGE_SIZE_BYTES) return null;
  const ext = path.extname(imagePath).toLowerCase();
  const mimeType = MIME_TYPES[ext] || "image/png";
  const data = fs.readFileSync(imagePath).toString("base64");
  return { mimeType, data };
}

// In-memory downscale for the local backend. Returns a JPEG buffer base64'd;
// the source file on disk is never modified. Returns null if the image is
// unreadable, or {tooSmall} if it is under 32px (llama.cpp's mtmd requires
// both dimensions >= 2, and anything that small is junk anyway).
//
// Deliberately no on-disk size cap, unlike readImageBase64 — nothing leaves
// this process at full size, so a 22MB animated GIF becomes a ~35KB JPEG.
// Capping by file size would permanently skip images the downscale handles
// fine, and the scheduled tagger would burn a model startup retrying them
// every run, forever.
async function readImageResizedBase64(imagePath, maxDim) {
  const sharp = (await import("sharp")).default;
  let meta;
  try {
    meta = await sharp(imagePath).metadata();
  } catch (err) {
    console.error(
      `    ✗ ${path.basename(imagePath)}: unreadable image (${err?.message || err})`
    );
    return null;
  }
  if (!meta.width || !meta.height || meta.width < 32 || meta.height < 32) {
    return { tooSmall: true };
  }
  const buf = await sharp(imagePath)
    .resize({ width: maxDim, height: maxDim, fit: "inside", withoutEnlargement: true })
    // JPEG has no transparency; without this, see-through areas turn black.
    .flatten({ background: "#fff" })
    .jpeg({ quality: 85 })
    .toBuffer();
  return { mimeType: "image/jpeg", data: buf.toString("base64") };
}

// Small vision models tag plainly light screens "Dark Mode", and prompting does
// not stop it. Median brightness settles it: genuinely dark screens in the
// library sit under 60 of 255 and light ones over 200. Only ever removes the
// tag, since a dark photo or video frame is not a dark-mode screen.
const DARK_MODE_MAX_BRIGHTNESS = 128;

async function isLightImage(buffer) {
  const sharp = (await import("sharp")).default;
  const pixels = await sharp(buffer)
    .resize(64, 64, { fit: "fill" })
    .greyscale()
    .raw()
    .toBuffer();
  return pixels.sort()[pixels.length >> 1] >= DARK_MODE_MAX_BRIGHTNESS;
}

async function asyncPool(limit, items, fn) {
  const results = [];
  const executing = new Set();
  for (const [i, item] of items.entries()) {
    const p = fn(item, i).then((r) => { executing.delete(p); return r; });
    executing.add(p);
    results.push(p);
    if (executing.size >= limit) await Promise.race(executing);
  }
  return Promise.all(results);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function isTransientError(err) {
  const status = err?.status ?? err?.response?.status;
  if (status === 429 || status === 500 || status === 502 || status === 503 || status === 504) {
    return true;
  }
  const msg = String(err?.message || "").toLowerCase();
  return (
    msg.includes("503") ||
    msg.includes("overloaded") ||
    msg.includes("unavailable") ||
    msg.includes("rate limit") ||
    msg.includes("timeout") ||
    msg.includes("econnreset") ||
    msg.includes("fetch failed")
  );
}

// Minimal RFC-4180 CSV parser: handles `"..."` quoting, embedded commas, and
// doubled quotes `""`. Assumes newlines never appear inside a quoted field.
function parseCsv(text) {
  const rows = [];
  const lines = text.split(/\r?\n/).filter((l) => l.length > 0);
  for (const line of lines) {
    const fields = [];
    let i = 0;
    while (i < line.length) {
      if (line[i] === '"') {
        let val = "";
        i++;
        while (i < line.length) {
          if (line[i] === '"' && line[i + 1] === '"') { val += '"'; i += 2; }
          else if (line[i] === '"') { i++; break; }
          else { val += line[i++]; }
        }
        fields.push(val);
        if (line[i] === ",") i++;
      } else {
        let end = line.indexOf(",", i);
        if (end === -1) end = line.length;
        fields.push(line.slice(i, end));
        i = end + 1;
      }
    }
    rows.push(fields);
  }
  return rows;
}

function loadTaxonomy(root) {
  const csvPath = path.join(root, TAXONOMY_CSV);
  if (!fs.existsSync(csvPath)) {
    throw new Error(
      `Taxonomy file not found at ${csvPath}. ` +
      `The tagger needs ${TAXONOMY_CSV} at the repo root.`
    );
  }
  const rows = parseCsv(fs.readFileSync(csvPath, "utf-8"));
  const header = rows[0].map((h) => h.trim().toLowerCase());
  const iType = header.indexOf("type");
  const iGroup = header.indexOf("group");
  const iTag = header.indexOf("tag");
  const iDesc = header.indexOf("description");
  if (iType < 0 || iGroup < 0 || iTag < 0 || iDesc < 0) {
    throw new Error(`Unexpected CSV header in ${TAXONOMY_CSV}: ${rows[0].join(",")}`);
  }
  // Group by Type → Group → [{tag, desc}]
  const byType = new Map();
  const allowed = new Set();
  const allowedByType = new Map(); // Type → Set<tag>
  for (const row of rows.slice(1)) {
    if (row.length < 4) continue;
    const type = row[iType].trim();
    const group = row[iGroup].trim();
    const tag = row[iTag].trim();
    const desc = row[iDesc].trim();
    if (!type || !tag) continue;
    if (!byType.has(type)) byType.set(type, new Map());
    const byGroup = byType.get(type);
    if (!byGroup.has(group)) byGroup.set(group, []);
    byGroup.get(group).push({ tag, desc });
    allowed.add(tag);
    if (!allowedByType.has(type)) allowedByType.set(type, new Set());
    allowedByType.get(type).add(tag);
  }
  return { byType, allowed, allowedByType };
}

function formatTaxonomyForPrompt(byType) {
  const lines = [];
  for (const [type, byGroup] of byType) {
    lines.push(`### ${type.toUpperCase()}`);
    for (const [group, items] of byGroup) {
      lines.push(`\n# ${group}`);
      for (const { tag, desc } of items) {
        lines.push(`- ${tag}: ${desc}`);
      }
    }
    lines.push("");
  }
  return lines.join("\n");
}

// Split in two so the local backend can cache it: `instructions` carries the
// whole taxonomy and is byte-identical for every screenshot, `subject` is the
// only part that varies. Keep anything product-specific out of `instructions`.
function buildPrompt(productName, platform, taxonomy) {
  const vocab = formatTaxonomyForPrompt(taxonomy.byType);
  const subject = `Tag this screenshot. It is from "${productName}" (${platform} platform).`;
  const instructions = `You are tagging a single screenshot for a design-inspiration gallery.

You MUST pick tags from the controlled vocabulary below. DO NOT invent new tags. DO NOT paraphrase. Copy each tag string EXACTLY as written (same spelling, casing, punctuation).

Tags go into two buckets:

1. "screens" — the type of screen. Pick 1 to 3:
   - exactly one primary screen type that best describes what this screenshot shows;
   - optionally add "Dark Mode" if the screen is clearly in dark mode;
   - optionally add a Layouts tag if one clearly dominates.
   All picks MUST come from the SCREENS vocabulary below.

2. "ui_elements" — the interface components visible on screen. Pick 3 to 6 of the most salient ones, each DIFFERENT. Skip trivial or barely-visible ones, and DO NOT repeat a tag.
   All picks MUST come from the UI ELEMENTS vocabulary below.

Then caption it, describing only what is visible:

3. "title" — 3 to 8 words, at most ${TITLE_MAX_CHARS} characters, sentence case. Name the screen and what is distinctive about it, without the product name.
4. "description" — 1 or 2 sentences, at most ${DESCRIPTION_MAX_CHARS} characters: the layout, the pattern and any notable state.
Never put personal names, email addresses or account details in either, and no praise words.

## Vocabulary

${vocab}

## Output

Return ONLY a JSON object with exactly the shape:
{"screens": [...], "ui_elements": [...], "title": "...", "description": "..."}

No explanation, no markdown fences. Base every tag on what is actually in the screenshot — do not invent tags and do not add a tag just because it would commonly fit this kind of app.`;
  return { instructions, subject };
}

// A caption that breaks the limits is left out; the tags are still good.
function readCaptions(raw) {
  const captions = {};
  for (const field of ["title", "description"]) {
    const value = typeof raw?.[field] === "string" ? raw[field].trim() : "";
    if (captionProblems(field, value).length === 0) captions[field] = value;
  }
  return captions;
}

function parseTagsFromText(text, imageName, taxonomy) {
  try {
    const cleaned = text.replace(/```json\s*/g, "").replace(/```\s*/g, "").trim();
    // The prompt asks for an object, but older callers (or Gemini off-format)
    // may still return a flat array. Accept either.
    const objMatch = cleaned.match(/\{[\s\S]*\}/);
    const arrMatch = cleaned.match(/\[[\s\S]*?\]/);
    const jsonText = objMatch ? objMatch[0] : (arrMatch ? arrMatch[0] : cleaned);
    const raw = JSON.parse(jsonText);

    let candidates;
    if (Array.isArray(raw)) {
      candidates = raw;
    } else if (raw && typeof raw === "object") {
      const screens = Array.isArray(raw.screens) ? raw.screens : [];
      const ui = Array.isArray(raw.ui_elements) ? raw.ui_elements : [];
      candidates = [...screens, ...ui];
    } else {
      return null;
    }
    if (!candidates.every((t) => typeof t === "string")) return null;

    const seen = new Set();
    const kept = [];
    const dropped = [];
    for (const t of candidates) {
      const trimmed = t.trim();
      if (taxonomy.allowed.has(trimmed)) {
        if (!seen.has(trimmed)) { seen.add(trimmed); kept.push(trimmed); }
      } else {
        dropped.push(trimmed);
      }
    }
    if (dropped.length > 0) {
      console.error(`    ⚠ ${imageName}: dropped ${dropped.length} out-of-vocab tag(s): ${dropped.join(", ")}`);
    }
    return kept.length > 0 ? { tags: kept, ...readCaptions(raw) } : null;
  } catch {
    console.error(`    ✗ Failed to parse tags for ${imageName}: ${text}`);
  }
  return null;
}

// ---------------------------------------------------------------------------
// Backends
// ---------------------------------------------------------------------------

async function createGeminiBackend(taxonomy) {
  if (!process.env.GEMINI_API_KEY) {
    throw new Error("GEMINI_API_KEY environment variable is required for gemini backend.");
  }
  const { GoogleGenerativeAI } = await import("@google/generative-ai");
  const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
  const model = genAI.getGenerativeModel({ model: GEMINI_MODEL });

  return {
    name: "gemini",
    concurrency: 5,
    async tag(productName, platform, imagePath) {
      const img = readImageBase64(imagePath);
      if (!img) return null;
      const part = { inlineData: { mimeType: img.mimeType, data: img.data } };
      const { instructions, subject } = buildPrompt(productName, platform, taxonomy);
      const prompt = `${instructions}\n\n${subject}`;

      let text;
      for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
        try {
          const result = await model.generateContent([part, { text: prompt }]);
          text = result.response.text();
          break;
        } catch (err) {
          const transient = isTransientError(err);
          if (!transient || attempt === MAX_RETRIES) {
            const label = transient ? "API unavailable" : "API error";
            console.error(
              `    ✗ ${label} for ${path.basename(imagePath)} after ${attempt + 1} attempt(s): ${err?.message || err}`
            );
            return null;
          }
          const delay = RETRY_BASE_DELAY_MS * 2 ** attempt;
          console.error(
            `    ⟲ Transient error for ${path.basename(imagePath)} (attempt ${attempt + 1}/${MAX_RETRIES + 1}), retrying in ${delay}ms: ${err?.message || err}`
          );
          await sleep(delay);
        }
      }
      return parseTagsFromText(text, path.basename(imagePath), taxonomy);
    },
  };
}

function buildTagJsonSchema(taxonomy) {
  // Grammar-constrain the local model's output: a structured object with two
  // typed arrays, each drawing from a different enum. Without this, small VL
  // models emit free-text preambles, hit max_tokens in a loop, or pick only
  // from one type. llama.cpp converts this to a GBNF grammar that the sampler
  // enforces token-by-token. (`uniqueItems` isn't enforced by the grammar —
  // we de-dupe in post-processing instead.)
  const screensEnum = [...(taxonomy.allowedByType.get("Screens") || [])].sort();
  const uiEnum = [...(taxonomy.allowedByType.get("UI Elements") || [])].sort();
  return {
    type: "object",
    properties: {
      screens: {
        type: "array",
        items: { type: "string", enum: screensEnum },
        minItems: 1,
        maxItems: 3,
      },
      ui_elements: {
        type: "array",
        items: { type: "string", enum: uiEnum },
        minItems: 3,
        maxItems: 6,
      },
      // After the tag arrays, so captioning cannot influence which tags are
      // picked. Bounded, so a rambling answer cannot be cut off mid-JSON.
      title: { type: "string", minLength: 1, maxLength: TITLE_MAX_CHARS },
      description: { type: "string", minLength: 1, maxLength: DESCRIPTION_MAX_CHARS },
    },
    required: ["screens", "ui_elements", "title", "description"],
    additionalProperties: false,
  };
}

// POST JSON without fetch(): Node's fetch aborts if response headers take over
// 5 minutes, and a CPU runner can need that long for the first, uncached prompt.
// A server that hangs is given up on after REQUEST_TIMEOUT_MS. That error is
// worded so isTransientError() does not retry it: retries would outlast the CI
// job, which would then be killed before committing the tags it had finished.
const REQUEST_TIMEOUT_MS = 15 * 60_000;

function postJson(url, body) {
  const client = url.startsWith("https:") ? https : http;
  const payload = JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const fail = (err) => reject(new Error(`fetch failed: ${err.message}`));
    const req = client.request(
      url,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(payload),
        },
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("error", fail);
        res.on("end", () =>
          resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString("utf-8") })
        );
      }
    );
    req.on("error", fail);
    req.setTimeout(REQUEST_TIMEOUT_MS, () => {
      reject(new Error(`no response after ${REQUEST_TIMEOUT_MS / 60_000} minutes`));
      req.destroy();
    });
    req.end(payload);
  });
}

async function createLocalBackend(serverUrl, taxonomy) {
  // Ping /health to make sure llama-server is up before we start tagging.
  try {
    const res = await fetch(`${serverUrl}/health`, { method: "GET" });
    if (!res.ok) throw new Error(`status ${res.status}`);
  } catch (err) {
    throw new Error(
      `Local tagger not reachable at ${serverUrl} (${err?.message || err}). ` +
      `Start it with: scripts/start-local-tagger.sh`
    );
  }

  const schema = buildTagJsonSchema(taxonomy);

  return {
    name: "local",
    // Single in-flight request — local server is the bottleneck and parallelism
    // on CPU just thrashes. Override with --concurrency if you have a GPU.
    concurrency: 1,
    async tag(productName, platform, imagePath) {
      const img = await readImageResizedBase64(imagePath, LOCAL_IMAGE_MAX_DIM);
      if (!img) return null;
      if (img.tooSmall) {
        console.log(`    ⏭ ${path.basename(imagePath)} — skipped (image too small)`);
        return null;
      }
      const dataUrl = `data:${img.mimeType};base64,${img.data}`;
      const { instructions, subject } = buildPrompt(productName, platform, taxonomy);

      const body = {
        // model field is ignored by llama-server but required by some clients
        model: "local-tagger",
        // The taxonomy goes in the system message so it is processed once and
        // reused for every screenshot. Qwen3.5's recurrent state can only be
        // rewound to a checkpoint, and llama-server places one where the last
        // user message starts — with the taxonomy inside the user message,
        // every request re-processes all of it.
        messages: [
          { role: "system", content: instructions },
          {
            role: "user",
            content: [
              { type: "text", text: subject },
              { type: "image_url", image_url: { url: dataUrl } },
            ],
          },
        ],
        temperature: 0.1,
        max_tokens: 768,
        cache_prompt: true,
        // Qwen3.5 reasons before answering by default, which would eat
        // max_tokens before any JSON appears. Templates without this switch
        // (Qwen2.5-VL) ignore it.
        chat_template_kwargs: { enable_thinking: false },
        // llama.cpp server converts this to a GBNF grammar, forcing the model
        // to emit `{"screens": [...], "ui_elements": [...]}` with picks drawn
        // from the controlled vocabulary.
        response_format: {
          type: "json_schema",
          json_schema: { name: "tags", strict: true, schema },
        },
      };

      let text;
      for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
        try {
          const res = await postJson(`${serverUrl}/v1/chat/completions`, body);
          if (res.status !== 200) {
            const err = new Error(`HTTP ${res.status}: ${res.text.slice(0, 200)}`);
            err.status = res.status;
            throw err;
          }
          const json = JSON.parse(res.text);
          text = json.choices?.[0]?.message?.content || "";
          break;
        } catch (err) {
          const transient = isTransientError(err);
          if (!transient || attempt === MAX_RETRIES) {
            const label = transient ? "server unavailable" : "server error";
            console.error(
              `    ✗ Local ${label} for ${path.basename(imagePath)} after ${attempt + 1} attempt(s): ${err?.message || err}`
            );
            return null;
          }
          const delay = RETRY_BASE_DELAY_MS * 2 ** attempt;
          console.error(
            `    ⟲ Transient error for ${path.basename(imagePath)} (attempt ${attempt + 1}/${MAX_RETRIES + 1}), retrying in ${delay}ms: ${err?.message || err}`
          );
          await sleep(delay);
        }
      }
      const result = parseTagsFromText(text, path.basename(imagePath), taxonomy);
      if (result?.tags.includes("Dark Mode") && (await isLightImage(Buffer.from(img.data, "base64")))) {
        result.tags = result.tags.filter((t) => t !== "Dark Mode");
      }
      return result;
    },
  };
}

async function selectBackend(flags, taxonomy) {
  let choice = flags.backend;
  if (!choice) {
    // Auto-detect: prefer local if reachable, fall back to gemini.
    try {
      const res = await fetch(`${flags.localUrl}/health`, { method: "GET" });
      if (res.ok) choice = "local";
    } catch {
      // ignore
    }
    if (!choice) choice = process.env.GEMINI_API_KEY ? "gemini" : "local";
  }
  if (choice === "gemini") return createGeminiBackend(taxonomy);
  if (choice === "local") return createLocalBackend(flags.localUrl, taxonomy);
  throw new Error(`Unknown backend "${choice}". Use "gemini" or "local".`);
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  const flags = parseArgs();
  const root = repoRoot();

  const taxonomy = loadTaxonomy(root);
  console.log(
    `Loaded taxonomy: ${taxonomy.allowed.size} tags across ${taxonomy.byType.size} type(s).`
  );

  // Backlog report. Deliberately ahead of selectBackend() so CI can size up
  // the work without a model server running — starting one costs minutes.
  if (flags.countUntagged) {
    let images = 0;
    let productCount = 0;
    for (const product of collectProducts(root, flags)) {
      const tagsMap = tryReadTagsMap(product.dir);
      if (!tagsMap) continue;
      const pending = selectImagesToTag(listImages(product.dir), tagsMap, taxonomy, flags);
      if (pending.length === 0) continue;
      productCount++;
      images += pending.length;
    }
    console.log(JSON.stringify({ products: productCount, images }));
    return;
  }

  const backend = await selectBackend(flags, taxonomy);
  const concurrency = flags.concurrency ?? backend.concurrency;
  console.log(`Using backend: ${backend.name} (concurrency ${concurrency})`);

  // Wall-clock budget. Checked between products and between screenshots, so a
  // run always stops with completed products already written to disk rather
  // than being killed mid-pass and losing everything.
  const deadline = flags.maxMinutes === null ? null : Date.now() + flags.maxMinutes * 60_000;
  const outOfTime = () => deadline !== null && Date.now() >= deadline;
  if (deadline !== null) {
    console.log(`Time budget: ${flags.maxMinutes} minute(s). Unfinished work resumes next run.`);
  }

  // Records first, so new files have entries and renamed ones keep their ids.
  if (!flags.dryRun) {
    const plan = planSync(root, { product: flags.product });
    applySync(plan);
    for (const notice of plan.notices) console.log(`  ${notice}`);
    for (const error of plan.errors) console.error(`  ✗ ${error.message} (left untouched)`);
  }

  const products = collectProducts(root, flags);

  console.log(`Found ${products.length} product(s) to check.`);
  if (flags.limit !== Infinity) {
    console.log(`Limit: ${flags.limit} products per run (use --no-limit to process all)`);
  }
  console.log();

  let productsTagged = 0;
  let screenshotsTagged = 0;
  let productsSkipped = 0;
  let screenshotsDeferred = 0;
  let budgetExhausted = false;

  for (const product of products) {
    if (productsTagged >= flags.limit) {
      console.log(`\nReached limit of ${flags.limit} products. Run again to continue.`);
      break;
    }
    const images = listImages(product.dir);

    if (images.length === 0) {
      console.log(`⏭ ${product.platform}/${product.name} — no images found`);
      productsSkipped++;
      continue;
    }

    const existingTagsMap = tryReadTagsMap(product.dir);
    if (!existingTagsMap) {
      productsSkipped++;
      continue;
    }
    let toTag = selectImagesToTag(images, existingTagsMap, taxonomy, flags);

    // Only recorded files are sent to the model. There is nowhere to save the
    // rest, which happens when sync had to leave a product alone.
    if (!flags.dryRun && toTag.length > 0) {
      const recorded = new Set(loadRecord(product.dir)?.record.screenshots.map((s) => s.file));
      const unrecorded = toTag.filter((img) => !recorded.has(img)).length;
      if (unrecorded) {
        console.log(`⏭ ${product.platform}/${product.name} — ${unrecorded} image(s) have no record yet, skipped`);
      }
      toTag = toTag.filter((img) => recorded.has(img));
    }

    if (toTag.length === 0) {
      productsSkipped++;
      continue;
    }

    // Out of time: count what is left so the summary reports a true backlog,
    // and leave the files untouched for the next run to pick up.
    if (outOfTime()) {
      budgetExhausted = true;
      screenshotsDeferred += toTag.length;
      continue;
    }

    console.log(
      `🏷 ${product.platform}/${product.name} — tagging ${toTag.length}/${images.length} screenshots...`
    );

    const results = await asyncPool(concurrency, toTag, async (imgName) => {
      // Re-checked per screenshot: one gallery can hold dozens, which is far
      // longer than a budget should overrun.
      if (outOfTime()) return { imgName, result: null, deferred: true };
      const imgPath = path.join(product.dir, imgName);
      const result = await backend.tag(product.name, product.platform, imgPath);
      if (result) {
        console.log(`    ✓ ${imgName} → ${result.tags.join(", ")}`);
      }
      return { imgName, result };
    });

    const updatedTagsMap = { ...existingTagsMap };
    const tagged = new Map();
    for (const { imgName, result, deferred } of results) {
      if (deferred) {
        budgetExhausted = true;
        screenshotsDeferred++;
        continue;
      }
      if (result) {
        updatedTagsMap[imgName] = result.tags;
        tagged.set(imgName, result);
        screenshotsTagged++;
      }
    }

    const aggregated = aggregateTags(updatedTagsMap);
    console.log(`  → ${Object.keys(updatedTagsMap).length} screenshots, ${aggregated.length} unique tags`);

    // A partially tagged product is still worth writing — those screenshots
    // are done and the next run only picks up the ones still missing.
    if (flags.dryRun) {
      console.log(`  (dry run — not written)`);
    } else if (tagged.size > 0) {
      saveResults(product.dir, tagged);
      console.log(`  ✓ Written ${path.relative(root, path.join(product.dir, "gallery.json"))}`);
    }

    productsTagged++;
  }

  console.log(
    `\nDone. Products tagged: ${productsTagged}, Screenshots tagged: ${screenshotsTagged}, Products skipped: ${productsSkipped}`
  );

  if (budgetExhausted) {
    console.log(
      `Time budget of ${flags.maxMinutes} minute(s) reached — ${screenshotsDeferred} screenshot(s) left untagged. ` +
      `Everything tagged so far is written; the next run continues from here.`
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
