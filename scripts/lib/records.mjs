/**
 * records.mjs
 *
 * One record per product: `<Platform>/<Product>/gallery.json`. It is the only
 * descriptive file anyone edits; everything else is generated from it. This is
 * the shared reading, writing, id and vocabulary code for the Node tooling.
 *
 * Every function takes the repo root so the tests can run on a temp directory.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { loadPlatforms } from "./platforms.mjs";

export const RECORD_FILE = "gallery.json";
export const EXAMPLE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".mp4"]);
export const FORM_FACTORS = ["tablet", "foldable"];
export const ID_PATTERN = /^[0-9a-hjkmnp-tv-z]{8}$/;

// Crockford base32: no i, l, o or u, so an id survives being read aloud.
const ID_ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";

const RECORD_KEYS = ["name", "category", "styles", "tags", "screenshots"];
const ENTRY_KEYS = ["id", "file", "title", "description", "tags", "form_factor", "hash"];

export const TITLE_MAX_CHARS = 70;
export const TITLE_MIN_WORDS = 3;
export const TITLE_MAX_WORDS = 8;
export const DESCRIPTION_MAX_CHARS = 280;
export const DESCRIPTION_MAX_SENTENCES = 2;

const EMAIL_PATTERN = /[^\s@]+@[^\s@]+\.[a-z]{2,}/i;

export function isExampleFile(name) {
  return !name.startsWith(".") && EXAMPLE_EXTENSIONS.has(path.extname(name).toLowerCase());
}

/** Example files at the top level of a product folder, in code-unit order. */
export function listExampleFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && isExampleFile(e.name))
    .map((e) => e.name)
    .sort();
}

export function listProducts(root) {
  const products = [];
  for (const platform of loadPlatforms(root)) {
    const platformDir = path.join(root, platform);
    if (!fs.existsSync(platformDir)) continue;
    const folders = fs
      .readdirSync(platformDir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.startsWith("."))
      .map((e) => e.name)
      .sort();
    for (const folder of folders) {
      products.push({
        platform,
        folder,
        rel: `${platform}/${folder}`,
        dir: path.join(platformDir, folder),
      });
    }
  }
  return products;
}

// ---------------------------------------------------------------------------
// Ids and hashes
// ---------------------------------------------------------------------------

/**
 * A new id for `<Platform>/<Product>/<file>`. Derived from the path only so the
 * first migration is re-runnable; once stored it is never recomputed. `used` is
 * the set of ids already taken, and gains the one returned.
 */
export function makeId(relPath, used) {
  const base = relPath.normalize("NFC");
  for (let attempt = 1; ; attempt++) {
    const input = attempt === 1 ? base : `${base}#${attempt}`;
    const digest = crypto.createHash("sha256").update(input, "utf-8").digest();
    let bits = BigInt("0x" + digest.subarray(0, 5).toString("hex"));
    let id = "";
    for (let i = 0; i < 8; i++) {
      id = ID_ALPHABET[Number(bits & 31n)] + id;
      bits >>= 5n;
    }
    if (!used.has(id)) {
      used.add(id);
      return id;
    }
  }
}

export function hashFile(filePath) {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex").slice(0, 16);
}

// ---------------------------------------------------------------------------
// Records
// ---------------------------------------------------------------------------

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

// Only the shape the tooling needs to work on a record without losing data.
// Field-level rules belong to the validator.
function assertShape(record, file) {
  const fail = (why) => {
    throw new Error(`${file}: ${why}`);
  };
  if (!isObject(record)) fail("must be a JSON object");
  for (const key of ["styles", "tags", "screenshots"]) {
    if (record[key] != null && !Array.isArray(record[key])) fail(`"${key}" must be a list`);
  }
  const seen = new Set();
  for (const entry of record.screenshots ?? []) {
    if (!isObject(entry) || typeof entry.file !== "string" || entry.file === "") {
      fail(`every screenshot needs a "file" name`);
    }
    if (entry.tags != null && !Array.isArray(entry.tags)) fail(`"tags" of ${entry.file} must be a list`);
    if (seen.has(entry.file)) fail(`${entry.file} is listed twice`);
    seen.add(entry.file);
  }
}

/** `{ raw, record }`, or null when the product has no record yet. Throws if unreadable. */
export function loadRecord(dir) {
  const file = path.join(dir, RECORD_FILE);
  if (!fs.existsSync(file)) return null;
  const raw = fs.readFileSync(file, "utf-8");
  let record;
  try {
    record = JSON.parse(raw);
  } catch (err) {
    throw new Error(`${file}: invalid JSON (${err.message})`);
  }
  assertShape(record, file);
  return { raw, record };
}

function orderKeys(obj, keys) {
  const out = {};
  for (const k of keys) if (obj[k] !== undefined) out[k] = obj[k];
  for (const k of Object.keys(obj)) if (!keys.includes(k)) out[k] = obj[k];
  return out;
}

/** The one on-disk form of a record, so saving an unchanged record changes nothing. */
export function serializeRecord(record) {
  const screenshots = [...(record.screenshots ?? [])]
    .map((entry) => {
      const copy = { ...entry };
      for (const k of ["title", "description", "form_factor"]) {
        if (copy[k] === "" || copy[k] === null) delete copy[k];
      }
      return orderKeys(copy, ENTRY_KEYS);
    })
    .sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  return JSON.stringify(orderKeys({ ...record, screenshots }, RECORD_KEYS), null, 2) + "\n";
}

/** Temp file plus rename: an interrupted run never leaves half a file behind. */
export function writeFileAtomic(file, content) {
  // Dot-prefixed so a stray temp file is never mistaken for an example.
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.tmp`);
  fs.writeFileSync(tmp, content, "utf-8");
  fs.renameSync(tmp, file);
}

export function saveRecord(dir, record) {
  const file = path.join(dir, RECORD_FILE);
  const content = serializeRecord(record);
  if (fs.existsSync(file) && fs.readFileSync(file, "utf-8") === content) return false;
  writeFileAtomic(file, content);
  return true;
}

// ---------------------------------------------------------------------------
// Titles and descriptions
// ---------------------------------------------------------------------------

/** Why `value` is not an acceptable title or description. Empty when it is. */
export function captionProblems(field, value) {
  if (typeof value !== "string" || value.trim() === "") return [`${field} must be a non-empty string`];
  const problems = [];
  const max = field === "title" ? TITLE_MAX_CHARS : DESCRIPTION_MAX_CHARS;
  const length = [...value].length;
  if (length > max) problems.push(`${field} is ${length} characters (limit ${max})`);
  if (EMAIL_PATTERN.test(value)) problems.push(`${field} contains an email address`);
  if (field === "title") {
    const words = value.trim().split(/\s+/).length;
    if (words < TITLE_MIN_WORDS || words > TITLE_MAX_WORDS) {
      problems.push(`title is ${words} words (${TITLE_MIN_WORDS}-${TITLE_MAX_WORDS})`);
    }
  } else {
    const sentences = value
      // Abbreviations whose dots do not end a sentence.
      .replace(/\b(e\.g|i\.e|vs)\./gi, "$1")
      // A stop ends a sentence only before a capital, digit or quote, so that
      // "etc. and" or "Search... field" is not counted as two.
      .split(/[.!?]+(?=\s+["'\u201c\u2018(]?[\p{Lu}\p{N}]|\s*$)/u)
      .filter((s) => s.trim() !== "").length;
    if (sentences > DESCRIPTION_MAX_SENTENCES) {
      problems.push(`description is ${sentences} sentences (limit ${DESCRIPTION_MAX_SENTENCES})`);
    }
  }
  return problems;
}

// ---------------------------------------------------------------------------
// Vocabularies
// ---------------------------------------------------------------------------

// Minimal RFC-4180 CSV parser: quoting, embedded commas and doubled quotes.
// Newlines never appear inside a quoted field in these files.
export function parseCsv(text) {
  const rows = [];
  for (const line of text.split(/\r?\n/).filter((l) => l.length > 0)) {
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

function csvColumns(root, name, columns) {
  const file = path.join(root, name);
  if (!fs.existsSync(file)) return null;
  const rows = parseCsv(fs.readFileSync(file, "utf-8"));
  const header = (rows[0] ?? []).map((h) => h.trim().toLowerCase());
  const at = columns.map((c) => header.indexOf(c));
  if (at.some((i) => i < 0)) throw new Error(`${file}: header must include ${columns.join(", ")}`);
  return rows.slice(1).map((row) => at.map((i) => (row[i] ?? "").trim()));
}

/** The controlled per-screenshot tags, or null if the CSV is absent. */
export function loadScreenshotTags(root) {
  const rows = csvColumns(root, "screenshot_tags.csv", ["tag"]);
  return rows && new Set(rows.map(([tag]) => tag).filter(Boolean));
}

/** `{ categories, styles }` from product_tags.csv, or null if absent. */
export function loadProductVocab(root) {
  const rows = csvColumns(root, "product_tags.csv", ["type", "tag"]);
  if (!rows) return null;
  const of = (type) => new Set(rows.filter(([t, tag]) => t === type && tag).map(([, tag]) => tag));
  return { categories: of("Category"), styles: of("Style") };
}

/** A root-level JSON object such as product_tag_map.json, or null if absent. */
export function loadJsonMap(root, name) {
  const file = path.join(root, name);
  if (!fs.existsSync(file)) return null;
  let data;
  try {
    data = JSON.parse(fs.readFileSync(file, "utf-8"));
  } catch (err) {
    throw new Error(`${file}: invalid JSON (${err.message})`);
  }
  if (!isObject(data)) throw new Error(`${file}: must be a JSON object`);
  return data;
}
