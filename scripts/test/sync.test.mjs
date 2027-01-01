import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { ID_PATTERN, makeId, serializeRecord } from "../lib/records.mjs";
import { entry, exists, fixture, read, record, snapshot, sync, write } from "./fixture.mjs";

const move = (root, from, to) => fs.renameSync(path.join(root, from), path.join(root, to));

test("new files get a record, ids and a page shell; a second run changes nothing", (t) => {
  const root = fixture(t, { "Web/Acme/b.png": "bee", "Web/Acme/a.png": "ay" });

  assert.equal(sync(root, "--check").code, 1);
  assert.equal(exists(root, "Web/Acme/gallery.json"), false, "--check writes nothing");

  assert.equal(sync(root).code, 0);
  const r = record(root, "Web/Acme");
  assert.deepEqual(Object.keys(r), ["name", "category", "styles", "tags", "screenshots"]);
  assert.equal(r.name, "Acme");
  assert.equal(r.category, null);
  assert.deepEqual(r.screenshots.map((s) => s.file), ["a.png", "b.png"]);
  assert.deepEqual(Object.keys(r.screenshots[0]), ["id", "file", "tags", "hash"]);
  assert.match(r.screenshots[0].id, ID_PATTERN);
  assert.equal(read(root, "Web/Acme/index.html"), "---\nlayout: gallery\n---\n");

  const before = snapshot(root);
  assert.equal(sync(root).code, 0);
  assert.equal(sync(root, "--check").code, 0);
  assert.deepEqual(snapshot(root), before);
  assert.equal(serializeRecord(r), read(root, "Web/Acme/gallery.json"));
});

test("webp and mp4 are examples; dotfiles, other types and subfolders are not", (t) => {
  const root = fixture(t, {
    "Web/Acme/a.webp": "1",
    "Web/Acme/b.MP4": "2",
    "Web/Acme/c.JPEG": "3",
    "Web/Acme/.hidden.png": "4",
    "Web/Acme/d.heic": "5",
    "Web/Acme/Sub/e.png": "6",
  });
  const result = sync(root);
  assert.deepEqual(record(root, "Web/Acme").screenshots.map((s) => s.file), ["a.webp", "b.MP4", "c.JPEG"]);
  assert.match(result.out, /1 file\(s\) in subfolders/);
});

test("a rename keeps the id and everything written about the file", (t) => {
  const root = fixture(t, { "Web/Acme/a.png": "ay" });
  sync(root);
  const r = record(root, "Web/Acme");
  Object.assign(r.screenshots[0], { title: "Sign in with email", tags: ["Login"] });
  write(root, "Web/Acme/gallery.json", serializeRecord(r));

  move(root, "Web/Acme/a.png", "Web/Acme/renamed.png");
  assert.equal(sync(root).code, 0);
  assert.deepEqual(entry(root, "Web/Acme", "renamed.png"), { ...r.screenshots[0], file: "renamed.png" });
  assert.equal(record(root, "Web/Acme").screenshots.length, 1);

  // The old name's derived id is taken, so a new file there gets another.
  write(root, "Web/Acme/a.png", "a different picture");
  sync(root);
  const ids = record(root, "Web/Acme").screenshots.map((s) => s.id);
  assert.equal(new Set(ids).size, 2);
  assert.equal(entry(root, "Web/Acme", "renamed.png").id, r.screenshots[0].id);
});

test("a move between products keeps the id, also when only one product is named", (t) => {
  const root = fixture(t, {
    "Web/Acme/a.png": "ay",
    "Web/Acme/stay.png": "stay",
    "Android/Other/z.png": "zed",
  });
  sync(root);
  const id = entry(root, "Web/Acme", "a.png").id;

  move(root, "Web/Acme/a.png", "Android/Other/a.png");
  assert.equal(sync(root, "--product", "Android/Other").code, 0);
  assert.equal(entry(root, "Android/Other", "a.png").id, id);
  assert.deepEqual(record(root, "Web/Acme").screenshots.map((s) => s.file), ["stay.png"]);
  assert.equal(sync(root, "--check").code, 0);
});

test("--product leaves other products alone", (t) => {
  const root = fixture(t, { "Web/Acme/a.png": "1", "Web/Other/b.png": "2" });
  assert.equal(sync(root, "--product", "Web/Acme").code, 0);
  assert.equal(exists(root, "Web/Other/gallery.json"), false);
  assert.equal(sync(root, "--product", "Web/Nope").code, 2);
  assert.equal(sync(root, "--chekc").code, 2, "a mistyped flag must not write");
  assert.equal(exists(root, "Web/Other/gallery.json"), false);
});

test("byte-identical files get different ids and both survive renames", (t) => {
  const root = fixture(t, { "Web/Acme/a.png": "same", "Web/Acme/b.png": "same" });
  sync(root);
  const [a, b] = record(root, "Web/Acme").screenshots;
  assert.notEqual(a.id, b.id);
  assert.equal(a.hash, b.hash);

  move(root, "Web/Acme/a.png", "Web/Acme/c.png");
  move(root, "Web/Acme/b.png", "Web/Acme/d.png");
  sync(root);
  assert.deepEqual(record(root, "Web/Acme").screenshots.map((s) => [s.file, s.id]), [["c.png", a.id], ["d.png", b.id]]);
});

test("a file replaced in place keeps its id, updates the hash and says so", (t) => {
  const root = fixture(t, { "Web/Acme/a.png": "first" });
  sync(root);
  const was = entry(root, "Web/Acme", "a.png");
  write(root, "Web/Acme/a.png", "second");
  const result = sync(root);
  const now = entry(root, "Web/Acme", "a.png");
  assert.equal(now.id, was.id);
  assert.notEqual(now.hash, was.hash);
  assert.match(result.out, /was replaced; review the title and description/);
});

test("a deleted file loses its entry", (t) => {
  const root = fixture(t, { "Web/Acme/a.png": "1", "Web/Acme/b.png": "2" });
  sync(root);
  fs.rmSync(path.join(root, "Web/Acme/a.png"));
  const result = sync(root);
  assert.deepEqual(record(root, "Web/Acme").screenshots.map((s) => s.file), ["b.png"]);
  assert.match(result.out, /removed "a\.png"/);
});

test("id collisions rehash, and NFC and NFD spellings of a path agree", () => {
  const first = makeId("Web/Acme/a.png", new Set());
  const used = new Set([first]);
  const second = makeId("Web/Acme/a.png", used);
  assert.notEqual(second, first);
  assert.match(second, ID_PATTERN);
  assert.ok(used.has(second));
  assert.equal(makeId("Web/Caf\u00e9/a.png", new Set()), makeId("Web/Cafe\u0301/a.png", new Set()));
});

const OLD_INDEX = `---
layout: gallery
gallery-directory: Acme Bank
redirect_from:
  - /Mobile/Acme/
tags: [Banking, Booking, Minimal, Clean design, Surveys, Mystery]
tablet_images:
  - tab.png
  - both.png
foldable_images:
  - both.png
image_tags:
  "a.png":
    - Login
    - Button
---
<p>body stays</p>
`;

const oldStyle = () => ({
  "Android/Acme/index.html": OLD_INDEX,
  "Android/Acme/tags.json": JSON.stringify({ "a.png": ["Login", "Button"], "tab.png": ["Card"] }),
  "Android/Acme/a.png": "1",
  "Android/Acme/tab.png": "2",
  "Android/Acme/both.png": "3",
});

test("old-style input is absorbed, then removed", (t) => {
  const root = fixture(t, oldStyle());
  const result = sync(root);
  assert.equal(result.code, 0, result.all);

  const r = record(root, "Android/Acme");
  assert.equal(r.name, "Acme Bank");
  assert.equal(r.category, "Finance");
  assert.deepEqual(r.styles, ["Minimalist"], "duplicates merge");
  assert.deepEqual(r.tags, ["Travel", "Survey", "Mystery"], "a second category is kept as a tag");
  assert.deepEqual(entry(root, "Android/Acme", "a.png").tags, ["Login", "Button"]);
  assert.deepEqual(entry(root, "Android/Acme", "tab.png").tags, ["Card"]);
  assert.equal(entry(root, "Android/Acme", "tab.png").form_factor, "tablet");
  assert.equal(entry(root, "Android/Acme", "both.png").form_factor, "foldable");
  assert.match(result.out, /not in product_tag_map\.json were kept as plain tags: Mystery/);

  assert.equal(
    read(root, "Android/Acme/index.html"),
    "---\nlayout: gallery\nredirect_from:\n  - /Mobile/Acme/\n---\n<p>body stays</p>\n"
  );
  assert.equal(exists(root, "Android/Acme/tags.json"), false);
  assert.equal(sync(root, "--check").code, 0);
});

test("record values win over old-style input, and product_categories.json over the map", (t) => {
  const root = fixture(t, { ...oldStyle(), "product_categories.json": '{"Android/Acme":"Travel"}' });
  sync(root);
  assert.equal(record(root, "Android/Acme").category, "Travel");

  const r = record(root, "Android/Acme");
  r.screenshots.find((s) => s.file === "a.png").tags = ["Card"];
  write(root, "Android/Acme/gallery.json", serializeRecord(r));
  write(root, "Android/Acme/index.html", OLD_INDEX);
  sync(root);
  assert.deepEqual(entry(root, "Android/Acme", "a.png").tags, ["Card"]);
  assert.equal(record(root, "Android/Acme").name, "Acme Bank");
  assert.equal(record(root, "Android/Acme").category, "Travel");
});

test("missing vocabulary stops the run before anything is written", (t) => {
  const root = fixture(t, { ...oldStyle(), "Web/Fine/x.png": "x" }, { vocabulary: {} });
  const before = snapshot(root);
  const result = sync(root);
  assert.equal(result.code, 2);
  assert.match(result.err, /product_tags\.csv, product_tag_map\.json, product_categories\.json are missing/);
  assert.deepEqual(snapshot(root), before);
});

for (const [name, bad] of [
  ["gallery.json", '{"name": "Acme", '],
  ["tags.json", "{nope"],
  ["index.html", "---\nlayout: [unclosed\n---\n"],
]) {
  test(`a malformed ${name} fails the run and leaves its product untouched`, (t) => {
    const root = fixture(t, { "Web/Acme/a.png": "1", [`Web/Acme/${name}`]: bad, "Web/Fine/b.png": "2" });
    const result = sync(root);
    assert.equal(result.code, 1);
    assert.match(result.err, new RegExp(`Web/Acme/${name}`));
    assert.equal(read(root, `Web/Acme/${name}`), bad);
    assert.equal(exists(root, "Web/Acme/gallery.json"), name === "gallery.json");
    assert.equal(record(root, "Web/Fine").screenshots.length, 1, "other products are still synced");
  });
}

test("an id is held, not lost, while the product it moved into cannot be read", (t) => {
  const root = fixture(t, { "Web/Acme/a.png": "ay", "Web/Other/b.png": "bee" });
  sync(root);
  const id = entry(root, "Web/Acme", "a.png").id;
  const good = read(root, "Web/Other/gallery.json");

  move(root, "Web/Acme/a.png", "Web/Other/a.png");
  write(root, "Web/Other/gallery.json", "{broken");
  assert.equal(sync(root).code, 1);
  assert.equal(entry(root, "Web/Acme", "a.png").id, id);

  write(root, "Web/Other/gallery.json", good);
  assert.equal(sync(root).code, 0);
  assert.equal(entry(root, "Web/Other", "a.png").id, id);
});

test("file names with U+202F and other non-ASCII bytes round-trip exactly", (t) => {
  const name = "Screenshot 2024-03-27 at 4.25.59\u202fPM — caf\u00e9.png";
  const root = fixture(t, {
    "Web/Acme/index.html": `---\nlayout: gallery\ngallery-directory: Acme\nimage_tags:\n  "${name}":\n    - Login\n---\n`,
    [`Web/Acme/${name}`]: "pm",
  });
  assert.equal(sync(root).code, 0);
  const [shot] = record(root, "Web/Acme").screenshots;
  assert.equal(shot.file, name);
  assert.deepEqual(shot.tags, ["Login"]);
  assert.ok(read(root, "Web/Acme/gallery.json").includes("\u202f"), "literal, not escaped");
  assert.equal(sync(root, "--check").code, 0);
});
