// Phase 3 web tests: node --test web/test/phase3.test.mjs
// Settings CSS (defaults = today's tokens, values validated, colours screen only),
// column widths (parsing, colgroup, never in the document or the saved text),
// exportHTML with widths. The live never-dirty checks against window.mdv run in
// headless Chrome: web/scripts/phase3-chrome.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import * as esbuild from "esbuild";
import { rawPlugin } from "../raw-plugin.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const web = path.resolve(here, "..");
const fixtures = path.join(here, "fixtures");
const outdir = path.join(web, "node_modules/.cache/mdv-phase3");

await esbuild.build({
  entryPoints: ["fidelity", "wikilink", "export", "settings", "colwidths", "mermaid"].map((n) => path.join(web, `src/${n}.ts`)),
  outdir,
  bundle: true,
  format: "esm",
  platform: "node",
  packages: "external",
  plugins: [rawPlugin],
  outExtension: { ".js": ".mjs" },
  logLevel: "error",
});

const dom = new JSDOM("<!doctype html><div id=app></div>", { pretendToBeVisual: true });
for (const k of ["window", "document", "navigator", "Node", "HTMLElement", "Element", "DOMParser", "MutationObserver", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame", "Text", "DocumentFragment", "Range", "Selection", "KeyboardEvent", "MouseEvent", "Event", "CustomEvent", "InputEvent", "FocusEvent"]) {
  try { globalThis[k] = dom.window[k]; } catch {}
}

const { splitFrontmatter, createSnapshot, serializeWithSnapshot } = await import(path.join(outdir, "fidelity.mjs"));
const { wikilink } = await import(path.join(outdir, "wikilink.mjs"));
const { exportHTML, isShortToken } = await import(path.join(outdir, "export.mjs"));
const { settingsCss, defaultPalette, themeTokens, modeTokens, safeColor, fontFamily, editorFlags, parseRgba, contrast } = await import(path.join(outdir, "settings.mjs"));
const { parseWidths, sizeTable, tableKey } = await import(path.join(outdir, "colwidths.mjs"));
const { isMermaid, mermaidConfig, errorMessage, luminance, svgDataUrl } = await import(path.join(outdir, "mermaid.mjs"));
const { Editor, rootCtx, defaultValueCtx, editorViewCtx, serializerCtx } = await import("@milkdown/kit/core");
const { commonmark } = await import("@milkdown/kit/preset/commonmark");
const { gfm } = await import("@milkdown/kit/preset/gfm");

async function open(text) {
  const { bom, frontmatter, body } = splitFrontmatter(text);
  const root = document.createElement("div");
  document.body.appendChild(root);
  const editor = await Editor.make()
    .config((ctx) => { ctx.set(rootCtx, root); ctx.set(defaultValueCtx, body); })
    .use(commonmark).use(gfm).use(wikilink)
    .create();
  const view = editor.action((ctx) => ctx.get(editorViewCtx));
  const baseline = view.state.doc;
  const snap = createSnapshot(body, baseline);
  const serializer = editor.action((ctx) => ctx.get(serializerCtx));
  return {
    view,
    baseline,
    serializer,
    save: () => bom + frontmatter + serializeWithSnapshot(snap, view.state.doc, serializer),
    destroy: async () => { await editor.destroy(); root.remove(); },
  };
}

const LIGHT_DEFAULT = {
  background: "#ffffff", text: "#1d1d1f", secondaryText: "#57575c", accent: "#0a5bd3", heading: "#18428f",
  codeBackground: "#f6f7f9", codeText: "#a1306b", quoteRule: "#6c95dd",
  tableHeaderBackground: "rgba(10, 91, 211, 0.06)", selection: "rgba(0, 102, 214, 0.18)",
};
const DARK_DEFAULT = {
  background: "#1e1e1e", text: "#e8e8ea", secondaryText: "#b4b4b9", accent: "#5ea2ff", heading: "#9cc3ff",
  codeBackground: "#262629", codeText: "#f28cc0", quoteRule: "#4f7fc9",
  tableHeaderBackground: "rgba(94, 162, 255, 0.1)", selection: "rgba(90, 160, 255, 0.3)",
};
const TYPO = { bodyFont: "-apple-system", headingFont: "-apple-system", monoFont: "ui-monospace", sizePt: 16, lineHeight: 1.65, paragraphSpacing: 0.55, measurePx: 760, headingScale: "normal" };
const settings = (over = {}) => ({
  theme: { light: { ...LIGHT_DEFAULT }, dark: { ...DARK_DEFAULT } },
  appearance: "system",
  typography: { ...TYPO },
  editor: { spellcheck: true, typewriter: false, focusMode: false },
  ...over,
});

/** `--name: value` pairs of the first `html:root { }` inside `css` after `marker`. */
function declared(css, marker) {
  const at = css.indexOf(marker);
  assert.ok(at >= 0, marker);
  const open = css.indexOf("{", css.indexOf("html:root", at));
  const body = css.slice(open + 1, css.indexOf("}", open));
  return new Map(Array.from(body.matchAll(/(--[\w-]+):\s*([^;]+);/g), (m) => [m[1], m[2].trim()]));
}

// ---------------------------------------------------------------------------
// Settings

test("the built-in palettes are today's theme.css tokens (the values CONTRACT.md lists)", () => {
  assert.deepEqual(defaultPalette("light"), LIGHT_DEFAULT);
  assert.deepEqual(defaultPalette("dark"), DARK_DEFAULT);
});

test("default settings reproduce every theme.css token exactly, light and dark", () => {
  const css = settingsCss(settings());
  const { light, dark } = themeTokens();
  const lightOut = declared(css, "@media screen {");
  const darkOut = declared(css, "prefers-color-scheme: dark");
  for (const [k, v] of light) if (!/^--mdv-(font|size|line$|para|h\d|measure|gutter|radius|space|ease)/.test(k)) assert.equal(lightOut.get(k), v, `light ${k}`);
  for (const [k, v] of dark) if (!/^--mdv-(font|size|line$|para|h\d|measure|gutter|radius|space|ease)/.test(k)) assert.equal(darkOut.get(k), v, `dark ${k}`);
  // Typography defaults equal theme.css too.
  const typo = declared(css, "\nhtml:root {");
  for (const k of ["--mdv-size-base", "--mdv-line", "--mdv-para", "--mdv-measure", "--mdv-h1", "--mdv-h2", "--mdv-h3", "--mdv-h4"]) {
    assert.equal(typo.get(k), light.get(k), k);
  }
});

test("colours are screen only, typography is not; forced appearance sets color-scheme", () => {
  const sys = settingsCss(settings());
  const colourBlocks = sys.split("html:root").length - 1;
  assert.equal(colourBlocks, 3);
  assert.match(sys, /@media screen \{\s*html:root \{\s*--mdv-/);
  assert.match(sys, /@media screen and \(prefers-color-scheme: dark\)/);
  const dark = settingsCss(settings({ appearance: "dark" }));
  assert.match(dark, /color-scheme: dark;/);
  assert.equal(declared(dark, "@media screen {").get("--mdv-bg"), "#1e1e1e");
  assert.doesNotMatch(dark, /prefers-color-scheme/);
  const light = settingsCss(settings({ appearance: "light" }));
  assert.equal(declared(light, "@media screen {").get("--mdv-bg"), "#ffffff");
  // No colour ever outside @media screen.
  const typoBlock = sys.slice(sys.lastIndexOf("\nhtml:root {"));
  assert.doesNotMatch(typoBlock, /--mdv-(bg|text|accent)/);
});

test("a custom palette drives the derived tokens (no default white panels)", () => {
  const sepia = { background: "#f4ecd8", text: "#3b2f22", secondaryText: "#5e4d3a", accent: "#8a4b14", heading: "#6b3a10", codeBackground: "#ebe0c6", codeText: "#8c2f39", quoteRule: "#c19a6b", tableHeaderBackground: "#ebdfc3", selection: "rgba(138, 75, 20, 0.2)" };
  const t = modeTokens("light", sepia);
  assert.equal(t.get("--mdv-bg"), "#f4ecd8");
  assert.equal(t.get("--mdv-accent-ink"), "#6b3a10");
  assert.equal(t.get("--mdv-accent-ink-2"), "#6b3a10");
  assert.equal(t.get("--mdv-pre-bg"), "#ebe0c6");
  assert.equal(t.get("--mdv-th-bg"), "#ebdfc3");
  assert.equal(t.get("--mdv-text-3"), "#5e4d3a");
  assert.match(t.get("--mdv-bg-sunken"), /#f4ecd8/);
  assert.match(t.get("--mdv-line-color"), /#3b2f22/);
});

test("syntax colours reach 4.5:1 on the code background for every native preset", () => {
  // The shell's presets (mac/Settings.swift) plus a low-contrast custom one.
  const presets = {
    sepia: ["light", { background: "#f4ecd8", text: "#3b2f22", secondaryText: "#5e4d3a", accent: "#8a4510", heading: "#6b3a10", codeBackground: "#ebe1c8", codeText: "#7a2e2e", quoteRule: "#b08850", tableHeaderBackground: "#eadfc4", selection: "#c8a06a59" }],
    night: ["dark", { background: "#0f1724", text: "#dce3ee", secondaryText: "#a3b0c2", accent: "#7cb3ff", heading: "#a9c8ff", codeBackground: "#1a2436", codeText: "#f5a3c7", quoteRule: "#4a6fa8", tableHeaderBackground: "#1b2a40", selection: "#3d6db466" }],
    hcLight: ["light", { background: "#ffffff", text: "#000000", secondaryText: "#2e2e2e", accent: "#0038a8", heading: "#00266e", codeBackground: "#f0f0f0", codeText: "#7d003e", quoteRule: "#000000", tableHeaderBackground: "#e4e4e4", selection: "#0038a840" }],
    hcDark: ["dark", { background: "#000000", text: "#ffffff", secondaryText: "#dcdcdc", accent: "#8cc4ff", heading: "#bfe0ff", codeBackground: "#1a1a1a", codeText: "#ffa3d1", quoteRule: "#ffffff", tableHeaderBackground: "#1f1f1f", selection: "#8cc4ff59" }],
    translucentCode: ["light", { background: "#fdf6e3", text: "#333333", codeBackground: "rgba(200, 180, 120, 0.35)" }],
  };
  for (const [name, [slot, palette]] of Object.entries(presets)) {
    const t = modeTokens(slot, palette);
    const bg = parseRgba(t.get("--mdv-bg"));
    const code = parseRgba(t.get("--mdv-pre-bg"));
    const a = code[3];
    const surface = [0, 1, 2].map((i) => code[i] * a + bg[i] * (1 - a)).concat(1);
    for (const k of ["keyword", "string", "number", "comment", "function", "type", "property"]) {
      const c = parseRgba(t.get(`--mdv-syn-${k}`));
      assert.ok(c, `${name} ${k} is a concrete colour: ${t.get(`--mdv-syn-${k}`)}`);
      assert.ok(contrast(c, surface) >= 4.5, `${name} ${k} ${t.get(`--mdv-syn-${k}`)} = ${contrast(c, surface).toFixed(2)}:1`);
    }
  }
});

test("values that could escape the stylesheet are rejected", () => {
  for (const bad of ["red;} body{display:none", "url(x)", "#12345g", "", "x".repeat(80), 3, null, "rgb(1,2,3);", "expression(1)"]) {
    assert.equal(safeColor(bad), null, String(bad));
  }
  for (const good of ["#fff", "#A1B2C3", "rgba(1, 2, 3, 0.5)", "hsl(200 50% 40%)", "white"]) assert.equal(safeColor(good), good);
  assert.equal(fontFamily('Georgia"; } body {'), null);
  assert.equal(fontFamily("Iowan Old Style"), '"Iowan Old Style"');
  assert.equal(fontFamily("-apple-system"), "-apple-system");
  // Control characters: a form feed is a CSS newline and would break the
  // quoted string, dropping the next declaration too.
  for (const cc of ["\u000c", "\u000b", "\u0000", "\t", "\u001f", "\u007f", "\u0085"]) {
    assert.equal(fontFamily(`x${cc}}body{display:none}`), null, JSON.stringify(cc));
    assert.equal(fontFamily(`Geo${cc}rgia`), null, JSON.stringify(cc));
  }
  const ff = settingsCss(settings({ typography: { ...TYPO, bodyFont: "x\u000c}body{display:none}</style>", headingFont: "Georgia" } }));
  const ffTypo = declared(ff, "\nhtml:root {");
  assert.doesNotMatch(ff, /\u000c/);
  assert.match(ffTypo.get("--mdv-font-display"), /^"Georgia", /, "heading font survives a hostile body font");
  const css = settingsCss(settings({
    theme: { light: { ...LIGHT_DEFAULT, background: "red;}*{x:y" }, dark: DARK_DEFAULT },
    typography: { ...TYPO, bodyFont: "a}b", sizePt: 1e9, lineHeight: "x", measurePx: -5 },
  }));
  assert.doesNotMatch(css, /red;\}|a\}b|\*\{/);
  assert.equal(declared(css, "@media screen {").get("--mdv-bg"), "#ffffff");
  const typo = declared(css, "\nhtml:root {");
  assert.equal(typo.get("--mdv-size-base"), "40px");
  assert.equal(typo.get("--mdv-line"), "1.65");
  assert.equal(typo.get("--mdv-measure"), "320px");
  assert.equal(settingsCss(null).length > 0, true, "garbage input still yields the defaults");
});

test("typography: fonts, size, full width, heading scale, paragraph spacing", () => {
  const css = settingsCss(settings({ typography: { ...TYPO, bodyFont: "Charter", headingFont: "Avenir Next", monoFont: "Menlo", sizePt: 18, lineHeight: 1.8, paragraphSpacing: 1, measurePx: null, headingScale: "large" } }));
  const t = declared(css, "\nhtml:root {");
  assert.match(t.get("--mdv-font-text"), /^"Charter", -apple-system/);
  assert.match(t.get("--mdv-font-display"), /^"Avenir Next", /);
  assert.match(t.get("--mdv-font-code"), /^"Menlo", ui-monospace/);
  assert.equal(t.get("--mdv-size-base"), "18px");
  assert.equal(t.get("--mdv-line"), "1.8");
  assert.equal(t.get("--mdv-para"), "1em");
  assert.match(t.get("--mdv-measure"), /100vw/);
  assert.equal(t.get("--mdv-h1"), "2.45em");
  assert.equal(declared(settingsCss(settings({ typography: { ...TYPO, paragraphSpacing: 12 } })), "\nhtml:root {").get("--mdv-para"), "12px");
});

test("editor flags default safely", () => {
  assert.deepEqual(editorFlags({ editor: { spellcheck: false, typewriter: true, focusMode: true } }), { spellcheck: false, typewriter: true, focusMode: true });
  assert.deepEqual(editorFlags({ editor: { spellcheck: "no" } }), { spellcheck: true, typewriter: false, focusMode: false });
  assert.deepEqual(editorFlags(undefined), { spellcheck: true, typewriter: false, focusMode: false });
});

// ---------------------------------------------------------------------------
// Column widths

test("tableKey and parseWidths", () => {
  assert.equal(tableKey(2, 5), "table-2-5");
  const parsed = parseWidths({ "table-0-3": [100, 20.4, 9000], "table-1-2": [1, 2, 3], "x": [1], "table-2-1": ["a"], "table-3-2": [NaN, 4], "table-4-0": [] });
  assert.deepEqual(Object.fromEntries(parsed), { "table-0-3": [100, 40, 4000] });
  assert.equal(parseWidths(null).size, 0);
  assert.equal(parseWidths("x").size, 0);
});

test("sizeTable adds and removes a proportional colgroup", () => {
  const table = document.createElement("table");
  const tbody = document.createElement("tbody");
  table.append(tbody);
  sizeTable(table, [100, 300], 2);
  const cols = table.querySelectorAll("colgroup.mdv-cols > col");
  assert.equal(cols.length, 2);
  assert.match(cols[0].style.width, /^25(\.0+)?%$/);
  assert.match(cols[1].style.width, /^75(\.0+)?%$/);
  assert.equal(table.style.width, "400px");
  assert.ok(table.classList.contains("mdv-sized"));
  assert.equal(table.firstChild.tagName, "COLGROUP");
  sizeTable(table, [100, 100, 100], 2); // wrong count: removed
  assert.equal(table.querySelector("colgroup"), null);
  assert.equal(table.style.width, "");
  assert.ok(!table.classList.contains("mdv-sized"));
});

test("colwidth stays null in loaded docs and the Markdown serializer ignores it anyway", async () => {
  // prosemirror-tables' cell spec carries a `colwidth` attr; the app never sets
  // it (no columnResizing plugin). Even if something did, GFM cannot express it.
  const text = fs.readFileSync(path.join(fixtures, "tables.md"), "utf8");
  const d = await open(text);
  const cells = [];
  d.view.state.doc.descendants((node, pos) => {
    if (node.type.name === "table_cell" || node.type.name === "table_header") {
      assert.equal(node.attrs.colwidth, null);
      cells.push(pos);
    }
  });
  assert.ok(cells.length > 4);
  const before = d.serializer(d.view.state.doc);
  const tr = d.view.state.tr;
  for (const pos of cells) tr.setNodeAttribute(pos, "colwidth", [321]);
  d.view.dispatch(tr);
  const after = d.serializer(d.view.state.doc);
  assert.equal(after, before);
  assert.doesNotMatch(after, /321/);
  await d.destroy();
});

test("a colgroup in the rendered DOM never reaches the document or the saved text", async () => {
  const text = fs.readFileSync(path.join(fixtures, "tables.md"), "utf8");
  const d = await open(text);
  for (const table of d.view.dom.querySelectorAll("table")) {
    const count = table.querySelector("tr").children.length;
    sizeTable(table, Array.from({ length: count }, (_, i) => 80 + i * 10), count);
  }
  // Let ProseMirror's DOM observer see the mutations, then force a read.
  await new Promise((r) => setTimeout(r, 20));
  d.view.domObserver?.flush?.();
  assert.equal(d.save(), text);
  assert.equal(d.serializer(d.view.state.doc).includes("col"), false);
  await d.destroy();
});

test("isShortToken: dates and numbers yes, sentences and long ids no", () => {
  for (const t of ["2027-01-12", "12,400.00", "v1.2.3", "OK", "1234567890123456"]) assert.equal(isShortToken(t), true, t);
  for (const t of ["", "two words", "12345678901234567", "a\tb"]) assert.equal(isShortToken(t), false, t);
});

// ---------------------------------------------------------------------------
// Export

test("exportHTML applies column widths, keeps short tokens unbroken, stays script-free", async () => {
  const text = "| Item | Due | Notes |\n| --- | --- | --- |\n| Kickoff | 2027-01-12 | Scope agreed with everyone |\n\n| A |\n| - |\n| b |\n";
  const d = await open(text);
  const html = exportHTML(d.view.state.doc, { fileName: "w.md", document, columnWidths: { "table-0-3": [120, 110, 330], "table-1-1": [5, 6] } });
  assert.match(html, /<table class="mdv-sized" style="width: 560px;"><colgroup class="mdv-cols"><col style="width: 21.4286%;"><col style="width: 19.6429%;"><col style="width: 58.9286%;"><\/colgroup>/);
  assert.equal((html.match(/<colgroup/g) ?? []).length, 1, "mismatched widths ignored");
  assert.match(html, /<td class="mdv-nowrap">2027-01-12<\/td>|<td class="mdv-nowrap"><p>2027-01-12<\/p><\/td>/);
  assert.match(html, /table\.mdv-sized\s*\{\s*table-layout: fixed;/);
  assert.doesNotMatch(html, /<script|\son[a-z]+=|var\(--/i);
  // Without widths: no colgroup, no sizing.
  const plain = exportHTML(d.view.state.doc, { fileName: "w.md", document });
  assert.doesNotMatch(plain, /<colgroup|mdv-sized"/);
  assert.equal(d.save(), text);
  await d.destroy();
});

// --- Mermaid diagrams (src/mermaid.ts) ---------------------------------------------------------

test("mermaid: only mermaid/mmd fences have a preview language", () => {
  for (const l of ["mermaid", "MERMAID", " mmd "]) assert.equal(isMermaid(l), true, l);
  for (const l of ["", null, undefined, "js", "mermaidx", "graph"]) assert.equal(isMermaid(l), false, String(l));
});

test("mermaid: config is strict, no HTML labels, and directives cannot lower it", () => {
  for (const theme of ["default", "dark"]) {
    const c = mermaidConfig(theme);
    assert.equal(c.securityLevel, "strict");
    assert.equal(c.startOnLoad, false);
    assert.equal(c.htmlLabels, false);
    assert.equal(c.flowchart.htmlLabels, false);
    assert.equal(c.theme, theme);
    for (const key of ["secure", "securityLevel", "htmlLabels", "flowchart", "theme", "maxTextSize"]) assert.ok(c.secure.includes(key), key);
  }
});

test("mermaid: error line keeps the parse position and what was expected, never the caret art", () => {
  const msg = errorMessage(new Error("Parse error on line 3:\n...A --> \n---------^\nExpecting 'NODE_STRING', got 'EOF'"));
  assert.equal(msg, "Parse error on line 3: Expecting 'NODE_STRING', got 'EOF'");
  assert.equal(errorMessage("plain"), "plain");
  assert.ok(errorMessage(new Error("x".repeat(500))).length <= 200);
});

test("mermaid: dark detection from the computed background", () => {
  assert.ok(luminance("rgb(30, 30, 30)") < 0.2);
  assert.ok(luminance("#ffffff") > 0.9);
  assert.ok(luminance("rgba(255, 255, 255, 1)") > 0.9);
  assert.equal(luminance("transparent"), null);
});

test("mermaid: svg data URL is base64 (no raw < > in the attribute) and round-trips UTF-8", () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><text>Café → ✓</text></svg>';
  const url = svgDataUrl(svg);
  assert.match(url, /^data:image\/svg\+xml;base64,[A-Za-z0-9+/=]+$/);
  assert.equal(Buffer.from(url.split(",")[1], "base64").toString("utf8"), svg);
});

test("exportHTML: a rendered mermaid block becomes an SVG image; others and failures stay code", async () => {
  const text = "# D\n\n```mermaid\nflowchart TD\n  A --> B\n```\n\n```mermaid\nbroken\n```\n\n```js\nlet a = 1\n```\n";
  const d = await open(text);
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="40"><rect width="120" height="40"/></svg>';
  const html = exportHTML(d.view.state.doc, { fileName: "d.md", document, diagrams: new Map([["flowchart TD\n  A --> B", svg]]) });
  const imgs = html.match(/<img[^>]*>/g) ?? [];
  assert.equal(imgs.length, 1);
  assert.match(imgs[0], /class="mdv-diagram-light"/);
  assert.match(imgs[0], /alt="Diagram"/);
  assert.match(imgs[0], /src="data:image\/svg\+xml;base64,/);
  assert.match(imgs[0], /max-width: 120px/);
  assert.doesNotMatch(html, /<svg|<script|onerror/i);
  assert.match(html, /<div class="mdv-diagram">/);
  assert.match(html, /broken/);
  assert.match(html, /let a = 1/);
  // Without diagrams every block stays code (the Word/RTF path).
  const plain = exportHTML(d.view.state.doc, { fileName: "d.md", document });
  assert.doesNotMatch(plain, /<img/);
  assert.equal((plain.match(/<pre/g) ?? []).length, 3);
  // The document text is untouched by export.
  assert.equal(d.save(), text);
  await d.destroy();
});
