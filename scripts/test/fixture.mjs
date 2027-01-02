// A throwaway repo for the record tooling: same layout as the real one, with
// its own copy of the scripts so the command-line tools run against it.

import { execFile, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

export const VOCABULARY = {
  "product_tags.csv":
    "Type,Tag,Description\n" +
    "Category,Finance,Money\nCategory,Travel,Trips\nStyle,Minimalist,Sparse\nStyle,Dark Mode,Dark\n",
  "product_tag_map.json": JSON.stringify({
    Banking: { to: "category", tag: "Finance" },
    Booking: { to: "category", tag: "Travel" },
    Minimal: { to: "style", tag: "Minimalist" },
    "Clean design": { to: "style", tag: "Minimalist" },
    Surveys: { to: "tag", tag: "Survey" },
  }),
  "product_categories.json": "{}",
};

export function fixture(t, files = {}, { vocabulary = VOCABULARY } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "records-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  write(root, "_config.yml", "platforms: [Web, Android]\nphone_platforms: [Android]\n");
  write(root, "screenshot_tags.csv",
    "Type,Group,Tag,Description\nScreens,A,Login,Sign in\nScreens,A,Dark Mode,Dark\nUI Elements,B,Button,Press\n" +
    "UI Elements,B,Card,Box\nUI Elements,B,Icon,Glyph\n");
  for (const [name, content] of Object.entries({ ...vocabulary, ...files })) write(root, name, content);

  fs.cpSync(path.join(REPO, "scripts"), path.join(root, "scripts"), {
    recursive: true,
    filter: (src) => !/[\\/](test|\.models)$/.test(src) && !src.endsWith(".log"),
  });
  fs.symlinkSync(path.join(REPO, "node_modules"), path.join(root, "node_modules"));
  write(root, "package.json", '{"type":"module"}');
  return root;
}

export function write(root, name, content) {
  const full = path.join(root, name);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
}

export const read = (root, name) => fs.readFileSync(path.join(root, name), "utf-8");
export const record = (root, product) => JSON.parse(read(root, `${product}/gallery.json`));
export const entry = (root, product, file) =>
  record(root, product).screenshots.find((s) => s.file === file);
export const exists = (root, name) => fs.existsSync(path.join(root, name));

export function run(root, script, ...args) {
  const r = spawnSync(process.execPath, [path.join(root, "scripts", script), ...args], {
    cwd: root,
    encoding: "utf-8",
  });
  return { code: r.status, out: r.stdout, err: r.stderr, all: r.stdout + r.stderr };
}

// For runs that call back into a server living in the test process.
export function runAsync(root, script, ...args) {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [path.join(root, "scripts", script), ...args],
      { cwd: root, encoding: "utf-8" },
      (err, out, errOut) => resolve({ code: err ? err.code : 0, out, err: errOut, all: out + errOut })
    );
  });
}

export function sync(root, ...args) {
  return run(root, "sync-records.mjs", ...args);
}

// Every content file with its bytes, to show that a run changed nothing.
export function snapshot(root) {
  const out = {};
  for (const platform of ["Web", "Android"]) {
    const dir = path.join(root, platform);
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir, { recursive: true })) {
      const full = path.join(dir, name);
      if (fs.statSync(full).isFile()) out[`${platform}/${name}`] = fs.readFileSync(full, "base64");
    }
  }
  return out;
}
