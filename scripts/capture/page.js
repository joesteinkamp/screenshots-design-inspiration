// readPage runs in the signed-in page and only READS it. Changing that page in
// any way is unsafe: editors autosave DOM changes, and apps that find nodes by
// id would save placeholder text over real data. So: no writes, no resizing, no
// calls to functions the app may have wrapped (fetch, for one).
//
// It returns plain boxes and text. No app CSS, attributes or tag names are
// carried over, because CSS alone can draw text and pictures in endless ways.
// Each box gets measured values for the properties in PROPS and nothing else.
// Every string is replaced unless it is in `allow` (default-deny).
//
// drawCopy draws those boxes in a separate blank tab, under a policy that
// blocks images and scripts.

function readPage(cfg) {
  const norm = (s) => s.replace(/\s+/g, " ").trim();
  const allow = new Set(cfg.allow.map(norm));
  const issued = new Set();
  const counts = { text: 0, boxed: 0 };
  const POOL = ("a|an|oak|elm|moss|fern|cedar|maple|willow|juniper|hawthorn|sycamores|cottonwood|" +
    "honeysuckle|rhododendron").split("|");
  const approved = (s) => !/[\p{L}\p{N}\p{So}\p{Co}\p{Emoji_Modifier}]/u.test(s) || allow.has(norm(s)) || issued.has(norm(s));
  // Icon fonts use private characters. One small one is an icon; several could spell something.
  const icon = (s, cs) => /^\s*\p{Co}\s*$/u.test(s) && parseFloat(cs.fontSize) <= 48;
  function fakeWord(w) {
    const f = POOL.reduce((b, c) => (Math.abs(c.length - w.length) < Math.abs(b.length - w.length) ? c : b));
    if (w.length > 1 && w === w.toUpperCase() && w !== w.toLowerCase()) return f.toUpperCase();
    return w[0] !== w[0].toLowerCase() ? f[0].toUpperCase() + f.slice(1) : f;
  }
  function fake(s) {
    if (approved(s)) return s;
    counts.text++;
    const out = s.split(/([^\s@<>()]+@[^\s@<>()]+)/).map((part, i) => i % 2 ? "person@example.com"
      : part.replace(/[\p{L}\p{M}]+/gu, fakeWord)
          .replace(/\p{N}/gu, () => "2347"[Math.floor(Math.random() * 4)]) // digits the scan reads reliably
          .replace(/[\p{So}\p{Co}\p{Emoji_Modifier}][\p{M}\u200d\ufe0f]*/gu, "·")).join("");
    issued.add(norm(out));
    return out;
  }

  const PROPS = ("display position top right bottom left float clear z-index box-sizing width height " +
    "margin-top margin-right margin-bottom margin-left padding-top padding-right padding-bottom padding-left " +
    "border-top-width border-right-width border-bottom-width border-left-width border-top-style border-right-style " +
    "border-bottom-style border-left-style border-top-color border-right-color border-bottom-color border-left-color " +
    "border-top-left-radius border-top-right-radius border-bottom-right-radius border-bottom-left-radius " +
    "border-collapse border-spacing background-color background-image box-shadow opacity visibility overflow-x overflow-y " +
    "transform transform-origin flex-direction flex-wrap justify-content align-items align-content align-self justify-self " +
    "justify-items order row-gap column-gap grid-template-areas grid-template-columns grid-template-rows grid-column-start grid-column-end " +
    "grid-row-start grid-row-end vertical-align table-layout color font-family font-size font-weight font-style " +
    "font-stretch font-variant-caps font-feature-settings line-height letter-spacing word-spacing text-align text-indent " +
    "text-transform text-decoration-line text-decoration-color text-decoration-style text-overflow white-space word-break " +
    "overflow-wrap direction writing-mode list-style-type list-style-position accent-color -webkit-line-clamp -webkit-box-orient").split(" ");
  const SVGPROPS = "fill fill-opacity fill-rule stroke stroke-width stroke-opacity stroke-linecap stroke-linejoin stroke-dasharray opacity visibility display transform transform-origin transform-box font-size font-weight text-anchor".split(" ");
  const stops = (v) => v.replace(/^[\w-]+\((.*)\)$/, "$1").split(/,(?![^(]*\))/).length;
  const layers = (v) => v.split(/,(?![^(]*\))/).length;
  function value(p, v) {
    if (p === "font-family" || p === "font-feature-settings") return /^[\w\s,"'.-]+$/.test(v) ? v : "";
    if (p === "grid-template-areas") return /^[\w\s".-]+$/.test(v) ? v : ""; // names only, never drawn
    if (p === "background-image") // one simple fade; layered gradients can draw pictures
      return /^linear-gradient\(/.test(v) && !/gradient.*gradient|url|image/.test(v) && stops(v) <= 5 ? v : "";
    if (p === "box-shadow") return layers(v) <= 4 ? v : "";
    if (p === "list-style-type") return /^(none|disc|circle|square)$/.test(v) ? v : "disc"; // numbering can be real data
    if (p === "text-overflow") return v === "ellipsis" ? v : "";
    return /["']|url\(|path\(|shape\(|image|element\(|paint\(/.test(v) ? "" : v;
  }
  const styles = [], index = new Map();
  function style(cs, props, extra = "") {
    let s = "";
    for (const p of props) { const v = value(p, cs.getPropertyValue(p)); if (v) s += `${p}:${v};`; }
    // A mask we do not copy would turn an icon into a solid block.
    if (props === PROPS && cs.maskImage && cs.maskImage !== "none") s += "background:none;";
    s += extra;
    if (!index.has(s)) { index.set(s, styles.length); styles.push(s); }
    return index.get(s);
  }

  const SVG = "http://www.w3.org/2000/svg", HTML = "http://www.w3.org/1999/xhtml";
  const DROP = /^(head|script|noscript|template|style|link|meta|base|title|source|track|param|audio|datalist|option|optgroup)$/;
  const BOX = /^(img|canvas|video|iframe|frame|embed|object|portal|fencedframe|progress|meter|math)$/;
  const TABLE = /^(table|thead|tbody|tfoot|tr|td|th|caption|colgroup|col)$/;
  const SHAPE = /^(g|a|path|rect|circle|ellipse|line|polyline|polygon|text|tspan|switch)$/;
  const GEO = /^(d|x|y|dx|dy|width|height|cx|cy|r|rx|ry|x1|y1|x2|y2|points|transform|viewBox|preserveAspectRatio)$/;
  const W = innerWidth, H = innerHeight;
  const onScreen = (r) => r.width > 0 && r.height > 0 && r.right > 0 && r.bottom > 0 && r.left < W && r.top < H;
  const flat = "flex:none;";

  function pseudo(n, which) {
    const cs = getComputedStyle(n, which), c = cs.content;
    if (!c || c === "none" || c === "normal" || cs.display === "none") return null;
    const m = /^"((?:[^"\\]|\\.)*)"$/.exec(c); // attr(), counters, quotes and images are left blank
    const raw = m ? m[1].replace(/\\([0-9a-f]{1,6})\s?/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/\\(.)/g, "$1") : "";
    const t = icon(raw, cs) ? raw : fake(raw);
    return { s: style(cs, PROPS, flat), c: t ? [t] : [] };
  }
  function gray(n, cs) {
    counts.boxed++;
    const r = n.getBoundingClientRect();
    const size = cs.display === "inline" ? `display:inline-block;width:${r.width}px;height:${r.height}px;` : "";
    return { s: style(cs, PROPS, flat + size + "background:rgba(128,128,128,.28);overflow:hidden;"), c: [], on: onScreen(r) };
  }
  function shape(n, depth) {
    if (n.nodeType === 3) return fake(n.data);
    if (n.nodeType !== 1 || depth > 12) return null;
    let t = n.localName, src = n;
    if (t === "use") { // inline the icon it points at
      const id = (n.getAttribute("href") || n.getAttribute("xlink:href") || "").replace(/^#/, "");
      src = id && n.getRootNode().getElementById?.(id);
      if (!src || src.namespaceURI !== SVG) return null;
      t = "g";
    } else if (t !== "svg" && !SHAPE.test(t)) return null;
    const cs = getComputedStyle(n);
    if (cs.display === "none") return null;
    const a = {};
    for (const { name, value: v } of n.attributes) if (GEO.test(name) && !(t === "g" && /^(x|y|width|height)$/.test(name))) a[name] = v;
    const o = { t, svg: 1, a, s: style(cs, SVGPROPS), c: [] };
    const list = src === n ? n.childNodes : src.localName === "symbol" || src.localName === "svg" ? src.childNodes : [src];
    for (const c of list) { const k = shape(c, depth + 1); if (k) o.c.push(k); }
    if (src !== n && src.hasAttribute("viewBox")) // a symbol scales to the icon using it
      return { t: "svg", svg: 1, a: { viewBox: src.getAttribute("viewBox"), width: n.getAttribute("width") || "100%", height: n.getAttribute("height") || "100%" }, s: o.s, c: o.c };
    return o;
  }
  function kids(list) { const out = []; for (const c of list) { const k = read(c); if (k) out.push(k); } return out; }
  function read(n) {
    if (n.nodeType === 3) return n.parentElement && icon(n.data, getComputedStyle(n.parentElement)) ? n.data : fake(n.data);
    if (n.nodeType !== 1) return null;
    const t = n.localName, svg = n.namespaceURI === SVG;
    if (DROP.test(t) || (!svg && n.namespaceURI !== HTML)) return null;
    if (t === "br" || t === "wbr") return { t, c: [] };
    const cs = getComputedStyle(n);
    if (cs.display === "none") return null;
    const r = n.getBoundingClientRect();
    if (svg) {
      // Large drawings can be signatures, portraits or real figures in a chart.
      if (t !== "svg" || ((r.width > 48 || r.height > 48) && !cfg.allowSvg.some((s) => n.matches(s)))) return gray(n, cs);
      const o = shape(n, 0);
      return { ...o, a: { ...o.a, width: r.width, height: r.height }, s: style(cs, [...PROPS, ...SVGPROPS], flat + "overflow:hidden;"), on: onScreen(r) };
    }
    if (BOX.test(t) || (t === "input" && /^(image|file|color)$/.test(n.type))) return gray(n, cs);
    const o = { c: [], on: onScreen(r) };
    let extra = flat;
    if (n.matches(":modal, :popover-open")) extra += "z-index:2147483647;";
    if (TABLE.test(t)) { o.t = t; if (n.colSpan > 1) o.cs = n.colSpan; if (n.rowSpan > 1) o.rs = n.rowSpan; }
    if (t === "input" && /^(checkbox|radio|range)$/.test(n.type)) {
      o.t = "input"; o.type = n.type; o.checked = n.checked;
    } else if (t === "input" || t === "textarea" || t === "select") {
      const v = t === "select" ? n.selectedOptions[0]?.label || "" : n.type === "password" ? "" : n.value;
      const line = t !== "textarea" ? `line-height:${n.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom)}px;white-space:pre;` : "white-space:pre-wrap;";
      o.c = [v ? fake(v) : { s: style(cs, ["color"], "opacity:.6;"), t: "span", c: [n.placeholder ? fake(n.placeholder) : ""] }];
      extra += line + "overflow:hidden;" + (cs.display.startsWith("inline") ? "display:inline-block;" : "display:block;");
    } else {
      const inner = n.shadowRoot ? n.shadowRoot.childNodes
        : t === "slot" && n.assignedNodes({ flatten: true }).length ? n.assignedNodes({ flatten: true }) : n.childNodes;
      o.c = [pseudo(n, "::before"), ...kids(inner), pseudo(n, "::after")].filter(Boolean);
      if (n.scrollTop || n.scrollLeft) o.scroll = [n.scrollTop, n.scrollLeft];
    }
    o.s = style(cs, PROPS, extra);
    // Keep the space of anything off screen, not its contents.
    if (!o.on && !o.c.some((c) => c.on)) { if (cs.display !== "inline" && cs.display !== "contents") o.c = []; }
    else o.on = true;
    return o;
  }

  // Typefaces, so the copy looks right. Only the address is read here.
  const faces = [], clean = (v) => (/^[\w\s,"'.+%-]*$/.test(v) ? v : "");
  const loaded = new Set([...document.fonts].filter((f) => f.status === "loaded").map((f) => f.family.replace(/["']/g, "")));
  (function scan(list, base) {
    for (const r of list) {
      if (r.constructor.name === "CSSFontFaceRule" && loaded.has(r.style.getPropertyValue("font-family").replace(/["']/g, ""))) {
        const u = [...r.style.getPropertyValue("src").matchAll(/url\("?([^")]+)"?\)/g)].map((x) => x[1]);
        const url = u.length && new URL(u.find((x) => /woff2/.test(x)) || u[0], base).href;
        if (url && /^(https:|http:\/\/127\.0\.0\.1[:/]|data:font|data:application)/.test(url) && faces.length < 24)
          faces.push({ url, family: clean(r.style.getPropertyValue("font-family")), weight: clean(r.style.getPropertyValue("font-weight")), style: clean(r.style.getPropertyValue("font-style")), range: clean(r.style.getPropertyValue("unicode-range")) });
      } else if (r.cssRules) scan(r.cssRules, base);
    }
  })([...document.styleSheets].flatMap((s) => { try { return [...s.cssRules]; } catch { return []; } }), document.baseURI);

  const root = read(document.documentElement);
  const solid = [document.documentElement, document.body].map((e) => getComputedStyle(e).backgroundColor).find((c) => c !== "rgba(0, 0, 0, 0)");
  const dark = /dark/.test(getComputedStyle(document.documentElement).colorScheme) && matchMedia("(prefers-color-scheme: dark)").matches;
  return { root, styles, faces, back: solid || (dark ? "#121212" : "#fff"), dark, allow: [...allow], issued: [...issued], counts };
}

async function drawCopy(page) {
  const csp = document.createElement("meta");
  csp.httpEquiv = "Content-Security-Policy";
  csp.content = "default-src 'none'; style-src 'unsafe-inline'; font-src https: data: http://127.0.0.1:*";
  const ref = document.createElement("meta");
  ref.name = "referrer"; ref.content = "no-referrer";
  document.head.append(csp, ref);
  const q = (s) => JSON.stringify(s);
  const css = document.createElement("style");
  css.textContent = page.faces.map((f) => `@font-face{font-family:${f.family};src:url(${q(f.url)});${f.weight && `font-weight:${f.weight};`}${f.style && `font-style:${f.style};`}${f.range && `unicode-range:${f.range};`}}`).join("\n") +
    `\nhtml{background:${page.back};color-scheme:${page.dark ? "dark" : "light"}}body{margin:0;overflow:hidden}*{hyphens:none}\n` +
    page.styles.map((s, i) => `.s${i}{${s}}`).join("\n");
  document.head.append(css);
  const later = [];
  function make(o) {
    if (typeof o === "string") return document.createTextNode(o);
    const el = o.svg ? document.createElementNS("http://www.w3.org/2000/svg", o.t) : document.createElement(o.t || "div");
    for (const [k, v] of Object.entries(o.a || {})) el.setAttribute(k, v);
    if (o.s !== undefined) el.setAttribute("class", "s" + o.s);
    if (o.cs) el.colSpan = o.cs;
    if (o.rs) el.rowSpan = o.rs;
    if (o.type) { el.type = o.type; el.checked = o.checked; }
    for (const c of o.c) el.append(make(c));
    if (o.scroll) later.push(() => { [el.scrollTop, el.scrollLeft] = o.scroll; });
    return el;
  }
  document.body.replaceChildren(make(page.root));
  for (const f of later) f();
  await Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 4000))]);

  // One icon character alone is an icon. Several side by side can spell something,
  // even when each has an element of its own.
  const glyphs = [], icons = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (icons.nextNode()) if (/^\s*\p{Co}\s*$/u.test(icons.currentNode.data)) {
    const range = document.createRange(); range.selectNodeContents(icons.currentNode);
    glyphs.push([icons.currentNode, range.getBoundingClientRect()]);
  }
  const near = (a, b, line, start, end, size) => // in line one way, and close together the other way
    Math.abs(a[line] - b[line]) < size / 2 && Math.max(a[start], b[start]) - Math.min(a[end], b[end]) < size / 2;
  const touching = glyphs.filter(([n, a]) => glyphs.some(([m, b]) => m !== n && a.width && b.width &&
    (near(a, b, "top", "left", "right", a.height) || near(a, b, "left", "top", "bottom", a.width))));
  for (const [n] of touching) n.data = "·";

  // Re-check what was drawn without trusting what readPage meant to send.
  const norm = (s) => s.replace(/\s+/g, " ").trim();
  const known = new Set([...page.allow, ...page.issued].map(norm));
  let left = 0;
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) { const s = walk.currentNode.data; if (/[\p{L}\p{N}\p{So}\p{Emoji_Modifier}]|\p{Co}.*\p{Co}/su.test(s) && !known.has(norm(s))) left++; }
  left += document.body.querySelectorAll("img,image,canvas,video,iframe,embed,object,script,foreignObject,use,[style],[href],[src]").length;
  if (/url\(|(^|[;,])content\s*:|path\(/.test(page.styles.join())) left++;
  return [left, touching.length];
}
