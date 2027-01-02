import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { test } from "node:test";
import sharp from "sharp";
import { captionProblems, serializeRecord } from "../lib/records.mjs";
import { entry, exists, fixture, record, run, runAsync, snapshot, sync, write } from "./fixture.mjs";

function edit(root, product, change) {
  const r = record(root, product);
  change(r);
  write(root, `${product}/gallery.json`, serializeRecord(r));
}

const report = (root, ...args) => {
  const result = run(root, "validate-frontmatter.mjs", "--json", ...args);
  const json = JSON.parse(result.out);
  const rules = (kind) => json.results.flatMap((r) => r[kind].map((x) => x.rule));
  return { code: result.code, json, errors: rules("errors"), warnings: rules("warnings") };
};

test("validator: a synced repo passes, and unrecorded files only warn", (t) => {
  const root = fixture(t, { "Web/Acme/a.png": "1" });
  const before = report(root);
  assert.equal(before.code, 0);
  assert.deepEqual(before.warnings, ["no-record"]);

  sync(root);
  edit(root, "Web/Acme", (r) => (r.category = "Finance"));
  const clean = report(root);
  assert.equal(clean.code, 0);
  assert.deepEqual([...clean.errors, ...clean.warnings], []);
  assert.deepEqual(Object.keys(clean.json.summary), ["files", "fixed", "warnings", "errors"]);

  write(root, "Web/Acme/new.png", "2");
  const unrecorded = report(root);
  assert.equal(unrecorded.code, 0);
  assert.deepEqual(unrecorded.warnings, ["unrecorded-file"]);
});

test("validator: reports each record problem with a file and line", (t) => {
  const root = fixture(t, { "Web/Acme/a.png": "1", "Web/Acme/b.png": "2", "Web/Other/c.png": "3" });
  sync(root);
  const stolen = entry(root, "Web/Other", "c.png").id;
  edit(root, "Web/Acme", (r) => {
    r.category = "Food";
    r.styles = ["Loud"];
    Object.assign(r.screenshots[0], { id: stolen, title: "Too short", tags: ["Nope"], form_factor: "watch" });
    Object.assign(r.screenshots[1], { id: "BAD", description: "Mail me at someone@example.com." });
    r.screenshots.push({ id: "abcdefgh", file: "gone.png", tags: [], hash: "0".repeat(16) });
  });

  // Ids are checked repo-wide even when only one product is being validated.
  const result = report(root, "--paths=Web/Acme/gallery.json");
  assert.equal(result.code, 1);
  assert.equal(result.json.results.length, 1);
  assert.deepEqual(result.errors.sort(), [
    "bad-description", "bad-form-factor", "bad-id", "bad-title", "duplicate-id",
    "missing-file", "unknown-category", "unknown-style",
  ]);
  assert.deepEqual(result.warnings, ["tag-not-in-taxonomy"]);
  const [first] = result.json.results[0].errors.filter((e) => e.rule === "duplicate-id");
  assert.equal(first.file, "Web/Acme/gallery.json");
  assert.ok(first.line > 1);
});

test("validator: --paths-file takes folder names with commas", (t) => {
  const root = fixture(t, { "Web/Acme, Inc/a.png": "1", "Web/Other/b.png": "2" });
  sync(root);
  edit(root, "Web/Acme, Inc", (r) => (r.category = "Food"));
  write(root, "changed", "Web/Acme, Inc/gallery.json\0");
  const result = report(root, "--paths-file=changed");
  assert.equal(result.code, 1);
  assert.deepEqual(result.errors, ["unknown-category"]);
  assert.equal(result.json.results.length, 1);
});

test("validator: deleting a record fails while its screenshots remain", (t) => {
  const root = fixture(t, { "Web/Acme/a.png": "1", "Web/Acme/index.html": "---\nlayout: gallery\n---\n" });
  sync(root);
  fs.rmSync(path.join(root, "Web/Acme/gallery.json"));
  write(root, "changed", "Web/Acme/gallery.json\0");
  const deleted = report(root, "--paths-file=changed");
  assert.equal(deleted.code, 1);
  assert.deepEqual(deleted.errors, ["deleted-record"]);

  // A new product without a record yet is fine, and so is removing it all.
  write(root, "changed", "Web/Acme/index.html\0");
  assert.equal(report(root, "--paths-file=changed").code, 0);
  fs.rmSync(path.join(root, "Web/Acme"), { recursive: true });
  write(root, "changed", "Web/Acme/gallery.json\0Web/Acme/index.html\0");
  assert.equal(report(root, "--paths-file=changed").code, 0);
});

test("validator: invalid JSON fails, and YAML repairs still work", (t) => {
  const root = fixture(t, {
    "Web/Acme/gallery.json": '{\n  "name": "Acme",\n}\n',
    "Web/Acme/index.html": "---\nlayout: gallery\ntags: [A]\n    - Orphan\n---\n",
  });
  assert.deepEqual(report(root).errors, ["json-parse-error"]);
  assert.equal(run(root, "validate-frontmatter.mjs", "--fix").code, 1);
  fs.rmSync(path.join(root, "Web/Acme/gallery.json"));
  write(root, "Web/Acme/index.html", "---\nlayout: gallery\ntags: [A]\n    - Orphan\n---\n");
  assert.equal(run(root, "validate-frontmatter.mjs", "--fix").code, 2);
});

test("apply-descriptions: applies good lines, rejects bad ones, never overwrites", (t) => {
  const root = fixture(t, { "Web/Acme/a.png": "1", "Web/Acme/b.mp4": "2" });
  sync(root);
  const a = entry(root, "Web/Acme", "a.png").id;
  const b = entry(root, "Web/Acme", "b.mp4").id;
  const good = { title: "Sign in with email", description: "A centered form. One button, e.g. for email." };
  const jsonl = (name, ...lines) => {
    write(root, name, lines.map((l) => (typeof l === "string" ? l : JSON.stringify(l))).join("\n") + "\n");
    return name;
  };
  const apply = (...args) => run(root, "apply-descriptions.mjs", ...args);

  const first = jsonl(
    "one.jsonl",
    { id: a, ...good, tags: ["Login", "Button"] },
    { id: "zzzzzzzz", ...good },
    { id: b, title: "One two three four five six seven eight nine", description: good.description },
    { id: b, title: "Mail the team now", description: "Write to someone@example.com." },
    { id: b, title: good.title, description: "x".repeat(281) },
    { id: b, ...good, tags: ["Made Up"] },
    "not json"
  );
  const before = snapshot(root);
  assert.equal(apply("--dry-run", first).code, 1);
  assert.deepEqual(snapshot(root), before);

  const result = apply(first);
  assert.equal(result.code, 1);
  assert.match(result.out, /1 line\(s\) applied to 1 record\(s\), 0 already in place, 6 rejected/);
  for (const reason of [/unknown id/, /9 words/, /email address/, /281 characters/, /Made Up/, /not valid JSON/]) {
    assert.match(result.err, reason);
  }
  assert.equal(entry(root, "Web/Acme", "a.png").title, good.title);
  assert.deepEqual(entry(root, "Web/Acme", "a.png").tags, ["Login", "Button"]);
  assert.equal(entry(root, "Web/Acme", "b.mp4").title, undefined);

  const second = jsonl("two.jsonl", { id: a, title: "Another sign in", description: good.description, tags: ["Card"] });
  const refused = apply(second);
  assert.equal(refused.code, 1);
  assert.match(refused.err, /already has a title/);
  assert.equal(entry(root, "Web/Acme", "a.png").title, good.title);

  assert.equal(apply("--force", second).code, 0);
  assert.equal(entry(root, "Web/Acme", "a.png").title, "Another sign in");
  assert.deepEqual(entry(root, "Web/Acme", "a.png").tags, ["Login", "Button"], "existing tags stay");
  assert.equal(apply(second).code, 0, "applying the same lines again is not a rejection");
});

const picture = (width, height, colour) =>
  sharp({ create: { width, height, channels: 3, background: colour } }).png().toBuffer();

// Stands in for llama-server.
async function fakeModel(t, answer) {
  const requests = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      if (req.url === "/health") return res.end("ok");
      requests.push(JSON.parse(body));
      const content = JSON.stringify(answer(requests.length));
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ choices: [{ message: { content } }] }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  return { requests, url: `http://127.0.0.1:${server.address().port}` };
}

test("auto-tag: counts only untagged stills, then tags and captions them", async (t) => {
  const root = fixture(t, {
    "Web/Acme/a.png": await picture(64, 128, "#f00"),
    "Web/Acme/b.png": await picture(64, 128, "#0f0"),
    "Web/Acme/clip.mp4": "video",
  });
  const count = () => JSON.parse(run(root, "auto-tag.mjs", "--count-untagged").out.trim().split("\n").pop());
  assert.deepEqual(count(), { products: 1, images: 2 });
  assert.equal(exists(root, "Web/Acme/gallery.json"), false, "counting writes nothing");

  sync(root);
  edit(root, "Web/Acme", (r) => (r.screenshots[0].title = "Curated title stays here"));

  const model = await fakeModel(t, (n) => ({
    screens: ["Login"],
    ui_elements: ["Button", "Card", "Icon"],
    title: "Red login screen",
    // The second answer breaks a limit: its tags must still be kept.
    description: n === 1 ? "A plain red screen." : "y".repeat(400),
  }));
  const result = await runAsync(root, "auto-tag.mjs", "--backend", "local", "--local-url", model.url);
  assert.equal(result.code, 0, result.all);

  const a = entry(root, "Web/Acme", "a.png");
  const b = entry(root, "Web/Acme", "b.png");
  assert.deepEqual(a.tags, ["Login", "Button", "Card", "Icon"]);
  assert.equal(a.title, "Curated title stays here");
  assert.equal(a.description, "A plain red screen.");
  assert.equal(b.title, "Red login screen");
  assert.equal(b.description, undefined);
  assert.deepEqual(count(), { products: 0, images: 0 });

  assert.equal(model.requests.length, 2);
  const [request] = model.requests;
  assert.equal(request.max_tokens, 768);
  const { schema } = request.response_format.json_schema;
  assert.deepEqual(Object.keys(schema.properties), ["screens", "ui_elements", "title", "description"]);
  assert.deepEqual(schema.required, Object.keys(schema.properties));
  assert.equal(exists(root, "Web/Acme/tags.json"), false);
});

test("auto-tag: Dark Mode is kept on dark screens and removed from light ones", async (t) => {
  const root = fixture(t, {
    "Web/Acme/dark.png": await picture(64, 128, "#111"),
    "Web/Acme/light.png": await picture(64, 128, "#f8f8fc"),
  });
  const model = await fakeModel(t, () => ({
    screens: ["Login", "Dark Mode"],
    ui_elements: ["Button", "Card", "Icon"],
  }));
  const result = await runAsync(root, "auto-tag.mjs", "--backend", "local", "--local-url", model.url);
  assert.equal(result.code, 0, result.all);
  assert.deepEqual(entry(root, "Web/Acme", "dark.png").tags, ["Login", "Dark Mode", "Button", "Card", "Icon"]);
  assert.deepEqual(entry(root, "Web/Acme", "light.png").tags, ["Login", "Button", "Card", "Icon"]);
});

test("auto-tag: a product sync cannot fix never sinks the run", async (t) => {
  const image = await picture(64, 128, "#00f");
  const broken = "---\nlayout: [unclosed\n---\n";
  const root = fixture(t, { "Web/Healthy/a.png": image, "Web/Stale/old.png": image });
  sync(root);
  for (const [name, content] of [
    ["Web/Stale/new.png", image],
    ["Web/Stale/index.html", broken],
    ["Web/Unrecorded/b.png", image],
    ["Web/Unrecorded/index.html", broken],
  ]) {
    write(root, name, content);
  }
  const untouched = () => Object.entries(snapshot(root)).filter(([n]) => /Unrecorded|index\.html|new\.png/.test(n));
  const before = untouched().filter(([n]) => !n.startsWith("Web/Healthy"));

  const model = await fakeModel(t, () => ({ screens: ["Login"], ui_elements: ["Button", "Card", "Icon"] }));
  const result = await runAsync(root, "auto-tag.mjs", "--backend", "local", "--local-url", model.url);
  assert.equal(result.code, 0, result.all);
  assert.equal(model.requests.length, 2, "a.png and old.png only");
  assert.deepEqual(entry(root, "Web/Healthy", "a.png").tags, ["Login", "Button", "Card", "Icon"]);
  assert.deepEqual(record(root, "Web/Stale").screenshots.map((s) => s.file), ["old.png"]);
  assert.equal(exists(root, "Web/Unrecorded/gallery.json"), false);
  assert.deepEqual(untouched().filter(([n]) => !n.startsWith("Web/Healthy")), before);
});

test("descriptions: abbreviations and ellipses do not count as sentences", () => {
  const ok = (text) => assert.deepEqual(captionProblems("description", text), [], text);
  ok("A U.S. map with pins, e.g. stores. A list sits below.");
  ok("Filters for size, color, etc. and a Search... field. Results update live.");
  assert.equal(captionProblems("description", "One. Two. 3 more.").length, 1);
});

test("mark scripts set form_factor, and each clears only its own value", async (t) => {
  const root = fixture(t, {
    "Android/Acme/phone.png": await picture(450, 1000, "#000"),
    "Android/Acme/tablet.png": await picture(750, 1000, "#111"),
    "Android/Acme/fold.png": await picture(900, 1000, "#222"),
  });
  sync(root);
  const factors = () => record(root, "Android/Acme").screenshots.map((s) => [s.file, s.form_factor]);

  const before = snapshot(root);
  assert.equal(run(root, "mark-tablet-screenshots.mjs").code, 0);
  assert.deepEqual(snapshot(root), before, "report only without --write");

  const expected = [["fold.png", "foldable"], ["phone.png", undefined], ["tablet.png", "tablet"]];
  for (const order of [["tablet", "foldable"], ["foldable", "tablet"]]) {
    edit(root, "Android/Acme", (r) => r.screenshots.forEach((s) => delete s.form_factor));
    for (const kind of order) {
      assert.equal(run(root, `mark-${kind}-screenshots.mjs`, "--write").code, 0);
    }
    assert.deepEqual(factors(), expected, order.join(" then "));
  }
});
