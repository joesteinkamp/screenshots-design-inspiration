/**
 * validate-records.mjs
 *
 * The gallery.json half of validate-frontmatter.mjs. Returns results in the
 * same shape, so the report and pr-comment.mjs treat both alike.
 */

import fs from "node:fs";
import path from "node:path";
import {
  FORM_FACTORS,
  ID_PATTERN,
  RECORD_FILE,
  captionProblems,
  listExampleFiles,
  listProducts,
  loadProductVocab,
  loadScreenshotTags,
} from "./records.mjs";

const RECORD_KEYS = new Set(["name", "category", "styles", "tags", "screenshots"]);
const ENTRY_KEYS = new Set(["id", "file", "title", "description", "tags", "form_factor", "hash"]);

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isText = (v) => typeof v === "string" && v !== "";
const isTextList = (v) => Array.isArray(v) && v.every(isText);

// Which product folders a --paths list touches; null means all of them.
function selected(root, explicitPaths) {
  if (!explicitPaths?.length) return null;
  return new Set(
    explicitPaths
      .filter((p) => path.basename(p) === RECORD_FILE || path.basename(p) === "index.html")
      .map((p) => path.dirname(path.resolve(root, p)).normalize("NFC"))
  );
}

function parseErrorLine(raw, err) {
  const at = /position (\d+)/.exec(err.message);
  return at ? raw.slice(0, Number(at[1])).split("\n").length : 1;
}

function checkRecord(context, product, record, raw, result) {
  const { vocab, screenshotTags, owners } = context;
  const lines = raw.split("\n");
  // The first line at or after `from` holding `"key": value`.
  const lineOf = (key, value, from = 1) => {
    const needle = `"${key}": ${JSON.stringify(value)}`;
    const i = lines.findIndex((l, n) => n >= from - 1 && l.includes(needle));
    return i < 0 ? from : i + 1;
  };
  const report = (list, rule, line, message, extra = {}) =>
    list.push({ rule, file: result.file, line, message, ...extra });
  const error = (rule, line, message) => report(result.errors, rule, line, message);
  const warn = (rule, line, message, extra) => report(result.warnings, rule, line, message, extra);

  if (!isObject(record)) return error("record-shape", 1, "The record must be a JSON object.");

  if (!isText(record.name)) error("required-field", 1, '"name" must be a non-empty string.');
  if (record.category === undefined) error("required-field", 1, '"category" is missing (use null if unknown).');
  else if (record.category === null) warn("no-category", 1, "No category yet.");
  else if (!isText(record.category)) error("record-shape", 1, '"category" must be a string or null.');
  else if (vocab && !vocab.categories.has(record.category)) {
    error("unknown-category", lineOf("category", record.category), `"${record.category}" is not a Category in product_tags.csv.`);
  }

  for (const key of ["styles", "tags"]) {
    if (!isTextList(record[key])) error("required-field", 1, `"${key}" must be a list of strings.`);
  }
  if (vocab && isTextList(record.styles)) {
    for (const style of record.styles) {
      if (!vocab.styles.has(style)) error("unknown-style", 1, `"${style}" is not a Style in product_tags.csv.`);
    }
  }
  if (!vocab && (record.category || record.styles?.length)) {
    warn("no-vocabulary", 1, "product_tags.csv is missing, so category and styles were not checked.");
  }
  for (const key of Object.keys(record)) {
    if (!RECORD_KEYS.has(key)) warn("unknown-field", 1, `"${key}" is not a record field.`);
  }

  if (!Array.isArray(record.screenshots)) return error("required-field", 1, '"screenshots" must be a list.');

  const onDisk = new Set(listExampleFiles(product.dir));
  const listed = new Set();
  let from = 1;
  for (const entry of record.screenshots) {
    if (!isObject(entry) || !isText(entry.file)) {
      error("required-field", from, 'Every screenshot needs a "file" name.');
      continue;
    }
    const line = lineOf("file", entry.file, from);
    from = line;
    const name = entry.file;

    if (listed.has(name)) error("duplicate-file", line, `${name} is listed twice.`);
    listed.add(name);
    if (!onDisk.has(name)) {
      error("missing-file", line, `${name} is not in this folder. Run \`npm run sync\` after renaming or deleting.`);
    }

    if (entry.id === undefined || entry.hash === undefined) {
      warn("incomplete-entry", line, `${name} has no id or hash yet; \`npm run sync\` adds them.`);
    }
    if (entry.id !== undefined) {
      if (typeof entry.id !== "string" || !ID_PATTERN.test(entry.id)) error("bad-id", line, `"${entry.id}" (${name}) is not a well-formed id.`);
      else if (owners.get(entry.id).length > 1) {
        const where = owners.get(entry.id).join(", ");
        error("duplicate-id", line, `id ${entry.id} is used more than once: ${where}.`);
      }
    }

    if (!isTextList(entry.tags)) error("required-field", line, `"tags" of ${name} must be a list of strings.`);
    else if (screenshotTags) {
      for (const tag of entry.tags) {
        if (screenshotTags.has(tag)) continue;
        warn(
          "tag-not-in-taxonomy",
          line,
          `Tag "${tag}" (on ${name}) is not in screenshot_tags.csv. Either fix the spelling or add it to the taxonomy.`,
          { tag, where: name }
        );
      }
    }
    for (const field of ["title", "description"]) {
      if (entry[field] === undefined) continue;
      for (const problem of captionProblems(field, entry[field])) {
        error(`bad-${field}`, line, `${name}: ${problem}.`);
      }
    }
    if (entry.form_factor !== undefined && !FORM_FACTORS.includes(entry.form_factor)) {
      error("bad-form-factor", line, `${name}: form_factor must be ${FORM_FACTORS.join(" or ")}, or left out.`);
    }
    for (const key of Object.keys(entry)) {
      if (!ENTRY_KEYS.has(key)) warn("unknown-field", line, `"${key}" (${name}) is not a screenshot field.`);
    }
  }

  for (const name of onDisk) {
    if (!listed.has(name)) warn("unrecorded-file", 1, `${name} is not in the record yet; sync adds it.`);
  }
}

export function checkRecords(root, explicitPaths) {
  const scope = selected(root, explicitPaths);
  const named = new Set((explicitPaths ?? []).map((p) => path.resolve(root, p).normalize("NFC")));
  const products = listProducts(root);

  // Ids are unique across the whole repo, so all records are read even when
  // only a few are being reported on.
  const owners = new Map();
  const loaded = products.map((product) => {
    const file = path.join(product.dir, RECORD_FILE);
    if (!fs.existsSync(file)) return { product, file, raw: null };
    const raw = fs.readFileSync(file, "utf-8");
    let record;
    let failure = null;
    try {
      record = JSON.parse(raw);
    } catch (err) {
      failure = err;
    }
    for (const entry of Array.isArray(record?.screenshots) ? record.screenshots : []) {
      if (!entry?.id) continue;
      if (!owners.has(entry.id)) owners.set(entry.id, []);
      owners.get(entry.id).push(`${product.rel}/${entry.file}`);
    }
    return { product, file, raw, record, failure };
  });

  const context = {
    owners,
    vocab: loadProductVocab(root),
    screenshotTags: loadScreenshotTags(root),
  };
  const results = [];
  for (const { product, file, raw, record, failure } of loaded) {
    if (scope && !scope.has(product.dir.normalize("NFC"))) continue;
    const result = { file, applied: [], warnings: [], errors: [] };
    if (raw === null) {
      // Not an error: an image-only or old-style contribution is still fine.
      if (!listExampleFiles(product.dir).length) continue;
      // Named but absent: the change being checked deleted it. Sync would
      // rebuild the record with new ids for anything ever renamed or moved.
      if (named.has(file.normalize("NFC"))) {
        result.errors.push({
          rule: "deleted-record",
          file,
          line: 1,
          message: "gallery.json was deleted but its screenshots remain. Restore it: it holds their permanent ids.",
        });
      } else result.warnings.push({ rule: "no-record", file, line: 1, message: "No gallery.json yet; sync creates it." });
    } else if (failure) {
      result.errors.push({
        rule: "json-parse-error",
        file,
        line: parseErrorLine(raw, failure),
        message: `Invalid JSON: ${failure.message}`,
      });
    } else {
      checkRecord(context, product, record, raw, result);
    }
    results.push(result);
  }
  return results;
}
