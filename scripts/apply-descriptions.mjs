#!/usr/bin/env node

/**
 * apply-descriptions.mjs
 *
 * Merges titles and descriptions written elsewhere into the gallery records.
 * Each input line is JSON: {"id": "...", "title": "...", "description": "..."}
 * with an optional "tags" list, used only when the screenshot has none.
 *
 * Usage:
 *   node scripts/apply-descriptions.mjs batch1.jsonl batch2.jsonl
 *   node scripts/apply-descriptions.mjs --dry-run batch1.jsonl
 *   node scripts/apply-descriptions.mjs --force batch1.jsonl   # overwrite
 *
 * A rejected line is reported and skipped; the others are still applied, and
 * the exit code is 1.
 */

import fs from "node:fs";
import { repoRoot } from "./lib/platforms.mjs";
import {
  captionProblems,
  listProducts,
  loadRecord,
  loadScreenshotTags,
  saveRecord,
} from "./lib/records.mjs";

function parseArgs(args) {
  const flags = { dryRun: false, force: false, files: [] };
  for (const arg of args) {
    if (arg === "--dry-run") flags.dryRun = true;
    else if (arg === "--force") flags.force = true;
    else if (arg.startsWith("--")) throw new Error(`Unknown option ${arg}.`);
    else flags.files.push(arg);
  }
  if (!flags.files.length) throw new Error("Usage: apply-descriptions.mjs <file.jsonl...> [--dry-run] [--force]");
  return flags;
}

// id -> the places it is recorded, so an ambiguous id is never guessed at.
function indexRecords(root) {
  const byId = new Map();
  for (const product of listProducts(root)) {
    let stored;
    try {
      stored = loadRecord(product.dir);
    } catch (err) {
      console.error(`  [skip] ${err.message}`);
      continue;
    }
    for (const entry of stored?.record.screenshots ?? []) {
      if (!byId.has(entry.id)) byId.set(entry.id, []);
      byId.get(entry.id).push({ product, record: stored.record, entry });
    }
  }
  return byId;
}

// Returns why the line cannot be applied, or applies it to the entry in memory.
function applyLine(line, byId, allowedTags, force) {
  let data;
  try {
    data = JSON.parse(line);
  } catch (err) {
    return { reasons: [`not valid JSON (${err.message})`] };
  }
  const { id, title, description, tags } = data ?? {};
  const found = typeof id === "string" ? byId.get(id) : undefined;
  if (!found) return { reasons: [`unknown id ${JSON.stringify(id)}`] };
  if (found.length > 1) return { reasons: [`id ${id} is recorded ${found.length} times`] };
  const { entry } = found[0];

  const next = {};
  const reasons = [];
  for (const [field, value] of [["title", title], ["description", description]]) {
    const text = typeof value === "string" ? value.trim() : value;
    const problems = captionProblems(field, text);
    reasons.push(...problems);
    if (problems.length || entry[field] === text) continue;
    if (entry[field] && !force) reasons.push(`${id} already has a ${field} (use --force to replace it)`);
    else next[field] = text;
  }

  if (tags !== undefined && !entry.tags?.length) {
    if (!Array.isArray(tags) || tags.some((t) => typeof t !== "string")) {
      reasons.push("tags must be a list of strings");
    } else {
      const unknown = tags.filter((t) => !allowedTags.has(t));
      if (unknown.length) reasons.push(`not in screenshot_tags.csv: ${unknown.join(", ")}`);
      else if (tags.length) next.tags = [...new Set(tags)];
    }
  }

  if (reasons.length) return { reasons };
  const changed = Object.keys(next).length > 0;
  Object.assign(entry, next);
  return { reasons, changed, target: found[0] };
}

function main() {
  const flags = parseArgs(process.argv.slice(2));
  const root = repoRoot();
  const byId = indexRecords(root);
  const allowedTags = loadScreenshotTags(root) ?? new Set();

  const dirty = new Map();
  let applied = 0;
  let unchanged = 0;
  let rejected = 0;

  for (const file of flags.files) {
    // Split on newlines only: a description may legitimately hold U+2028.
    const lines = fs.readFileSync(file, "utf-8").split("\n");
    lines.forEach((line, i) => {
      if (!line.trim()) return;
      const { reasons, changed, target } = applyLine(line, byId, allowedTags, flags.force);
      if (reasons.length) {
        rejected++;
        console.error(`  [rejected] ${file}:${i + 1}: ${reasons.join("; ")}`);
      } else if (changed) {
        applied++;
        dirty.set(target.product.dir, target.record);
      } else {
        unchanged++;
      }
    });
  }

  if (!flags.dryRun) {
    for (const [dir, record] of dirty) saveRecord(dir, record);
  }
  console.log(
    `${applied} line(s) ${flags.dryRun ? "would be " : ""}applied to ${dirty.size} record(s), ` +
      `${unchanged} already in place, ${rejected} rejected.`
  );
  process.exitCode = rejected ? 1 : 0;
}

try {
  main();
} catch (err) {
  console.error(err.message);
  process.exitCode = 2;
}
