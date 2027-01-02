/**
 * form-factor.mjs
 *
 * Shared pass behind the mark-*-screenshots scripts: measure each recorded
 * still and set or clear one `form_factor` value in gallery.json. Each script
 * only ever clears its own value, so running one cannot undo the other.
 */

import path from "node:path";
import sharp from "sharp";
import { listExampleFiles, listProducts, loadRecord, saveRecord } from "./records.mjs";

// The stills sharp is asked to measure.
const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".gif"]);
const isStill = (file) => IMAGE_EXTS.has(path.extname(file).toLowerCase());

export async function markFormFactor(root, { platforms, factor, replaces = [], matches, write }) {
  let changed = 0;
  let total = 0;
  let unrecorded = 0;

  for (const product of listProducts(root).filter((p) => platforms.includes(p.platform))) {
    let stored;
    try {
      stored = loadRecord(product.dir);
    } catch (err) {
      console.log(`  skip (unreadable record): ${err.message}`);
      continue;
    }
    const entries = (stored?.record.screenshots ?? []).filter((e) => isStill(e.file));
    const files = new Set(listExampleFiles(product.dir).filter(isStill));
    unrecorded += [...files].filter((f) => !entries.some((e) => e.file === f)).length;

    let dirty = false;
    let marked = 0;
    for (const entry of entries) {
      if (!files.has(entry.file)) continue;
      let size;
      try {
        size = await sharp(path.join(product.dir, entry.file)).metadata();
      } catch {
        // Unreadable image: leave it as it is rather than guessing.
        continue;
      }
      if (!size.width || !size.height) continue;

      const current = entry.form_factor;
      let next = current;
      if (matches(size.width, size.height, `${product.rel}/${entry.file}`)) {
        if (!current || replaces.includes(current)) next = factor;
      } else if (current === factor) {
        next = undefined;
      }
      if (next === factor) marked++;
      if (next !== current) {
        entry.form_factor = next;
        dirty = true;
      }
    }

    if (!dirty) continue;
    changed++;
    total += marked;
    console.log(`  ${product.rel}: ${marked} ${factor} / ${files.size} images`);
    if (write) saveRecord(product.dir, stored.record);
  }

  console.log(
    `\n${changed} gallery(ies) ${write ? "updated" : "would change"}, ` +
      `${total} ${factor} screenshot(s) marked.`
  );
  if (unrecorded) {
    console.log(`${unrecorded} image(s) are not in gallery.json yet; run \`npm run sync\` first.`);
  }
  if (!write && changed) console.log("Re-run with --write to apply.");
}
