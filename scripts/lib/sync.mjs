/**
 * sync.mjs
 *
 * Makes the gallery records match the files on disk. `planSync` works the whole
 * change out in memory and writes nothing; `applySync` writes it. Used by
 * scripts/sync-records.mjs and, before tagging, by scripts/auto-tag.mjs.
 *
 * Planning is always repo-wide, even for one product: a screenshot moved to
 * another folder has to leave one record and enter another, or its id is lost.
 */

import fs from "node:fs";
import path from "node:path";
import yaml from "js-yaml";
import {
  RECORD_FILE,
  hashFile,
  isExampleFile,
  listExampleFiles,
  listProducts,
  loadJsonMap,
  loadProductVocab,
  loadRecord,
  makeId,
  serializeRecord,
  writeFileAtomic,
} from "./records.mjs";

// Frontmatter the records replaced. Still absorbed so that a contributor
// following old instructions loses nothing, then removed.
const LEGACY_KEYS = ["gallery-directory", "tags", "image_tags", "tablet_images", "foldable_images"];
const SHELL = "---\nlayout: gallery\n---\n";

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const unique = (list) => [...new Set(list)];

function stringList(value, what) {
  if (value == null) return [];
  if (!Array.isArray(value) || value.some((v) => v !== null && typeof v === "object")) {
    throw new Error(`${what} must be a list of text values`);
  }
  return unique(value.filter((v) => v !== null).map((v) => String(v).trim()).filter(Boolean));
}

function readShell(file) {
  if (!fs.existsSync(file)) return null;
  const raw = fs.readFileSync(file, "utf-8");
  const m = raw.match(/^---[ \t]*\r?\n((?:[\s\S]*?\r?\n)??)---[ \t]*(?:\r?\n|$)/);
  if (!m) throw new Error(`${file}: no frontmatter block`);
  let data;
  try {
    data = yaml.load(m[1]) ?? {};
  } catch (err) {
    throw new Error(`${file}: invalid YAML (${err.reason || err.message})`);
  }
  if (!isObject(data)) throw new Error(`${file}: frontmatter must be a set of keys`);
  return { raw, data, body: raw.slice(m[0].length) };
}

// Old-style per-screenshot and product fields from index.html and tags.json.
function readLegacy(dir, shell) {
  const tagsPath = path.join(dir, "tags.json");
  const data = shell?.data ?? {};
  const hasTagsJson = fs.existsSync(tagsPath);
  if (!hasTagsJson && !LEGACY_KEYS.some((k) => k in data)) return null;

  const imageTags = new Map();
  const addImageTags = (object, what) => {
    if (object == null) return;
    if (!isObject(object)) throw new Error(`${what} must map file names to tag lists`);
    for (const [file, tags] of Object.entries(object)) {
      const list = stringList(tags, `${what}["${file}"]`);
      imageTags.set(file, unique([...(imageTags.get(file) ?? []), ...list]));
    }
  };
  addImageTags(data.image_tags, `${path.join(dir, "index.html")}: image_tags`);
  if (hasTagsJson) {
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(tagsPath, "utf-8"));
    } catch (err) {
      throw new Error(`${tagsPath}: invalid JSON (${err.message})`);
    }
    addImageTags(parsed, tagsPath);
  }

  const index = path.join(dir, "index.html");
  return {
    name: data["gallery-directory"] == null ? null : String(data["gallery-directory"]),
    tags: stringList(data.tags, `${index}: tags`),
    imageTags,
    tablet: new Set(stringList(data.tablet_images, `${index}: tablet_images`)),
    foldable: new Set(stringList(data.foldable_images, `${index}: foldable_images`)),
    tagsJson: hasTagsJson ? tagsPath : null,
  };
}

function subfolderExamples(dir) {
  let count = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith(".")) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      count += subfolderExamples(full);
      count += fs.readdirSync(full).filter(isExampleFile).length;
    }
  }
  return count;
}

// A product that cannot be read keeps its files as they are. Its ids and hashes
// are still fished out of the text so they are not handed to anything else.
function scavenge(dir) {
  const file = path.join(dir, RECORD_FILE);
  const raw = fs.existsSync(file) ? fs.readFileSync(file, "utf-8") : "";
  const all = (re) => [...raw.matchAll(re)].map((m) => m[1]);
  return { ids: all(/"id"\s*:\s*"([^"]+)"/g), hashes: all(/"hash"\s*:\s*"([0-9a-f]{16})"/g) };
}

function loadProduct(product) {
  const files = listExampleFiles(product.dir);
  const p = { ...product, files, fileSet: new Set(files), broken: null };
  try {
    p.stored = loadRecord(p.dir);
    p.shell = readShell(path.join(p.dir, "index.html"));
    p.legacy = readLegacy(p.dir, p.shell);
  } catch (err) {
    p.broken = err.message;
    p.scavenged = scavenge(p.dir);
    return p;
  }
  p.record = p.stored ? structuredClone(p.stored.record) : {};
  p.entries = p.record.screenshots ?? [];
  return p;
}

// Old product tags are sorted into category, style and plain tag by the map.
function makeVocabulary(root) {
  let cached = null;
  return () => {
    if (cached) return cached;
    const vocab = loadProductVocab(root);
    const map = loadJsonMap(root, "product_tag_map.json");
    const categories = loadJsonMap(root, "product_categories.json");
    const missing = [
      !vocab && "product_tags.csv",
      !map && "product_tag_map.json",
      !categories && "product_categories.json",
    ].filter(Boolean);
    if (missing.length) {
      throw new Error(
        `Old-style product tags need sorting, but ${missing.join(", ")} ${missing.length > 1 ? "are" : "is"} ` +
          `missing from the repo root.`
      );
    }
    for (const [old, target] of Object.entries(map)) {
      const allowed = { category: vocab.categories, style: vocab.styles }[target?.to];
      if (typeof target?.tag !== "string" || (!allowed && target?.to !== "tag")) {
        throw new Error(`product_tag_map.json: "${old}" needs "to" (category, style or tag) and "tag".`);
      }
      if (allowed && !allowed.has(target.tag)) {
        throw new Error(`product_tag_map.json: "${target.tag}" is not a ${target.to} in product_tags.csv.`);
      }
    }
    for (const [rel, category] of Object.entries(categories)) {
      if (!vocab.categories.has(category)) {
        throw new Error(`product_categories.json: "${category}" (${rel}) is not a Category in product_tags.csv.`);
      }
    }
    cached = { map, categories };
    return cached;
  };
}

function absorb(p, vocabulary, notices, unmapped) {
  const { record, legacy } = p;
  if (!record.name && legacy.name) record.name = legacy.name;

  // The vocabulary is only required when there are old tags to sort.
  const { map, categories } = legacy.tags.length
    ? vocabulary()
    : { map: {}, categories: loadJsonMap(p.root, "product_categories.json") ?? {} };

  if (!record.category && Object.hasOwn(categories, p.rel)) record.category = categories[p.rel];
  const styles = [...(record.styles ?? [])];
  const tags = [...(record.tags ?? [])];
  for (const old of legacy.tags) {
    if (!Object.hasOwn(map, old)) {
      unmapped.add(old);
      tags.push(old);
      continue;
    }
    const { to, tag } = map[old];
    if (to === "style") styles.push(tag);
    else if (to === "tag") tags.push(tag);
    else if (!record.category) record.category = tag;
    // One category per product; a second one is kept as a tag, not dropped.
    else if (record.category !== tag) tags.push(tag);
  }
  record.styles = unique(styles);
  record.tags = unique(tags);

  const byName = new Map(p.entries.map((e) => [e.file, e]));
  const byNfc = new Map(p.entries.map((e) => [e.file.normalize("NFC"), e]));
  const find = (file) => byName.get(file) ?? byNfc.get(file.normalize("NFC"));

  for (const [file, imageTags] of legacy.imageTags) {
    const entry = find(file);
    if (!entry) {
      if (imageTags.length) {
        notices.push({ rel: p.rel, text: `${p.rel}: old tags for "${file}" were dropped, no such file.` });
      }
      continue;
    }
    if (!entry.tags?.length) entry.tags = imageTags;
  }
  // Foldable wins over tablet, as the gallery layout did.
  for (const [list, factor] of [[legacy.foldable, "foldable"], [legacy.tablet, "tablet"]]) {
    for (const file of list) {
      const entry = find(file);
      if (entry && !entry.form_factor) entry.form_factor = factor;
    }
  }
}

function shellContent(p) {
  if (!p.shell) return SHELL;
  const { data, body, raw } = p.shell;
  if (data.layout && !LEGACY_KEYS.some((k) => k in data)) return raw;
  const kept = { layout: data.layout || "gallery" };
  for (const [k, v] of Object.entries(data)) {
    if (k !== "layout" && !LEGACY_KEYS.includes(k)) kept[k] = v;
  }
  return `---\n${yaml.dump(kept, { lineWidth: -1, quotingType: '"', noRefs: true })}---\n${body}`;
}

const byPlace = (a, b) => (a.p.rel < b.p.rel ? -1 : a.p.rel > b.p.rel ? 1 : a.file < b.file ? -1 : a.file > b.file ? 1 : 0);

/**
 * Returns `{ errors, notices, writes, deletes }` and touches nothing. Throws if
 * something repo-wide (the vocabulary) is wrong, so nothing gets half-written.
 */
export function planSync(root, { product = null } = {}) {
  const products = listProducts(root)
    .map((p) => loadProduct({ ...p, root }))
    // A leftover folder with nothing in it is not a product.
    .filter((p) => p.broken || p.files.length || p.stored || p.shell || p.legacy);

  const only = product && product.replace(/\/+$/, "").normalize("NFC");
  if (only && !products.some((p) => p.rel.normalize("NFC") === only)) {
    throw new Error(`No product folder "${product}".`);
  }

  const healthy = products.filter((p) => !p.broken);
  const broken = products.filter((p) => p.broken);
  const notices = [];
  const note = (p, text) => notices.push({ rel: p.rel, text: `${p.rel}: ${text}` });

  const hashes = new Map();
  const hashOf = (p, file) => {
    const full = path.join(p.dir, file);
    if (!hashes.has(full)) hashes.set(full, hashFile(full));
    return hashes.get(full);
  };

  // Every id on record is spoken for before any new one is made.
  const usedIds = new Set(broken.flatMap((p) => p.scavenged.ids));
  for (const p of healthy) {
    for (const entry of p.entries) {
      if (!entry.id) continue;
      if (usedIds.has(entry.id)) note(p, `id ${entry.id} is used more than once; the validator will fail on it.`);
      usedIds.add(entry.id);
    }
  }

  const orphans = [];
  let unrecorded = [];
  for (const p of healthy) {
    p.next = [];
    for (const entry of p.entries) {
      if (p.fileSet.has(entry.file)) p.next.push(entry);
      else orphans.push({ p, file: entry.file, entry });
    }
    const recorded = new Set(p.next.map((e) => e.file));
    for (const file of p.files) if (!recorded.has(file)) unrecorded.push({ p, file });
  }
  orphans.sort(byPlace);
  unrecorded.sort(byPlace);

  // Renames and moves: same bytes, new place. A match inside the same product
  // is tried for everything first, so duplicates do not steal each other.
  const claimed = new Set();
  const moves = [];
  for (const sameProduct of [true, false]) {
    for (const orphan of orphans) {
      if (orphan.to || !orphan.entry.hash) continue;
      const to = unrecorded.find(
        (u) => !claimed.has(u) && (!sameProduct || u.p === orphan.p) && hashOf(u.p, u.file) === orphan.entry.hash
      );
      if (!to) continue;
      claimed.add(to);
      orphan.to = to;
      to.p.next.push({ ...orphan.entry, file: to.file });
      moves.push([orphan.p.rel, to.p.rel]);
      const where = to.p === orphan.p ? `"${to.file}"` : `${to.p.rel}/${to.file}`;
      note(orphan.p, `"${orphan.file}" is now ${where}; kept id ${orphan.entry.id}.`);
    }
  }
  unrecorded = unrecorded.filter((u) => !claimed.has(u));

  // A screenshot may have moved into or out of a product that cannot be read.
  // Hold its id until that file is fixed instead of dropping or re-issuing it.
  const brokenFiles = new Set();
  if (broken.length && (orphans.some((o) => !o.to) || unrecorded.length)) {
    for (const p of broken) for (const file of p.files) brokenFiles.add(hashOf(p, file));
  }
  const heldHashes = new Set(
    broken.flatMap((p) => p.scavenged.hashes).filter((hash) => !brokenFiles.has(hash))
  );

  for (const { p, file, entry, to } of orphans) {
    if (to) continue;
    if (entry.hash && brokenFiles.has(entry.hash)) {
      p.next.push(entry);
      note(p, `"${file}" seems to be in a product that cannot be read; keeping id ${entry.id} until it is fixed.`);
    } else {
      note(p, `removed "${file}" (id ${entry.id}); the file is gone.`);
    }
  }

  for (const p of healthy) {
    for (const entry of p.next) {
      if (!p.fileSet.has(entry.file)) continue;
      const hash = hashOf(p, entry.file);
      if (entry.hash && entry.hash !== hash) {
        note(p, `"${entry.file}" was replaced; review the title and description of ${entry.id}.`);
      }
      entry.hash = hash;
    }
  }

  // --product limits what is written, widened to wherever its screenshots went.
  const scope = new Set(only ? products.filter((p) => p.rel.normalize("NFC") === only).map((p) => p.rel) : products.map((p) => p.rel));
  for (let grew = true; grew; ) {
    grew = false;
    for (const pair of moves) {
      if (pair.some((r) => scope.has(r)) && !pair.every((r) => scope.has(r))) {
        pair.forEach((r) => scope.add(r));
        grew = true;
      }
    }
  }

  for (const u of unrecorded) {
    const hash = hashOf(u.p, u.file);
    if (heldHashes.has(hash)) {
      note(u.p, `not recording "${u.file}" yet; it may have come from a product that cannot be read.`);
      continue;
    }
    u.p.next.push({ id: null, file: u.file, tags: [], hash });
  }
  for (const p of [...healthy].filter((p) => scope.has(p.rel))) {
    for (const entry of [...p.next].sort((a, b) => (a.file < b.file ? -1 : 1))) {
      if (!entry.id) entry.id = makeId(`${p.rel}/${entry.file}`, usedIds);
    }
  }

  const vocabulary = makeVocabulary(root);
  const unmapped = new Set();
  const errors = broken.filter((p) => scope.has(p.rel)).map((p) => ({ rel: p.rel, message: p.broken }));
  const gains = new Set(moves.map(([, to]) => to));
  const records = [];
  const shells = [];
  const deletes = [];

  for (const p of healthy) {
    if (!scope.has(p.rel)) continue;
    p.entries = p.next;
    if (p.legacy) absorb(p, vocabulary, notices, unmapped);

    const record = {
      ...p.record,
      name: p.record.name || p.folder,
      category: p.record.category ?? null,
      styles: p.record.styles ?? [],
      tags: p.record.tags ?? [],
      screenshots: p.entries.map((e) => ({ ...e, tags: e.tags ?? [] })),
    };
    const content = serializeRecord(record);
    if (content !== p.stored?.raw) {
      records.push({ rel: p.rel, path: path.join(p.dir, RECORD_FILE), content });
    }
    const shell = shellContent(p);
    if (shell !== p.shell?.raw) shells.push({ rel: p.rel, path: path.join(p.dir, "index.html"), content: shell });
    if (p.legacy?.tagsJson) deletes.push({ rel: p.rel, path: p.legacy.tagsJson });

    const nested = subfolderExamples(p.dir);
    if (nested) note(p, `${nested} file(s) in subfolders are not part of the gallery; move them up to include them.`);
  }

  if (unmapped.size) {
    notices.push({
      rel: null,
      text:
        `${unmapped.size} old product tag(s) not in product_tag_map.json were kept as plain tags: ` +
        [...unmapped].sort().join(", "),
    });
  }

  // Records gaining a moved screenshot are written first: an interrupted run
  // then leaves a duplicate id (which is reported) rather than a lost one.
  records.sort((a, b) => Number(gains.has(b.rel)) - Number(gains.has(a.rel)));

  return {
    errors,
    notices: notices.filter((n) => n.rel === null || scope.has(n.rel)).map((n) => n.text),
    writes: [...records, ...shells],
    deletes,
  };
}

export function applySync(plan) {
  for (const { path: file, content } of plan.writes) writeFileAtomic(file, content);
  // Old files go last, once what they held is safely in the records.
  for (const { path: file } of plan.deletes) fs.rmSync(file);
}
