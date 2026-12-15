// Phase 2 web API tests: node --test web/test/phase2.test.mjs
// format commands (never dirty an untouched doc), outline/stats/plainText, exportHTML safety.
// Same bundling approach as fidelity.test.mjs (dependencies external, same Milkdown instance).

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
const outdir = path.join(web, "node_modules/.cache/mdv-phase2");

await esbuild.build({
  entryPoints: ["fidelity", "wikilink", "format", "docinfo", "export"].map((n) => path.join(web, `src/${n}.ts`)),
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
const { runFormat, FORMAT_COMMANDS } = await import(path.join(outdir, "format.mjs"));
const { outline, stats, plainText } = await import(path.join(outdir, "docinfo.mjs"));
const { exportHTML, exportStylesheet, lightTokens } = await import(path.join(outdir, "export.mjs"));
const { Editor, rootCtx, defaultValueCtx, editorViewCtx, serializerCtx } = await import("@milkdown/kit/core");
const { commonmark } = await import("@milkdown/kit/preset/commonmark");
const { gfm } = await import("@milkdown/kit/preset/gfm");
const { trailing } = await import("@milkdown/kit/plugin/trailing");
const { TextSelection } = await import("@milkdown/kit/prose/state");

async function open(text) {
  const { bom, frontmatter, body } = splitFrontmatter(text);
  const root = document.createElement("div");
  document.body.appendChild(root);
  const editor = await Editor.make()
    .config((ctx) => { ctx.set(rootCtx, root); ctx.set(defaultValueCtx, body); })
    .use(commonmark).use(gfm).use(trailing).use(wikilink)
    .create();
  const view = editor.action((ctx) => ctx.get(editorViewCtx));
  view.dispatch(view.state.tr);
  const baseline = view.state.doc;
  const snap = createSnapshot(body, baseline);
  const serializeBlock = editor.action((ctx) => ctx.get(serializerCtx));
  return {
    editor,
    view,
    baseline,
    format: (cmd) => editor.action((ctx) => runFormat(ctx, cmd)),
    select: (from, to = from) => view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, from, to))),
    save: () => bom + frontmatter + serializeWithSnapshot(snap, view.state.doc, serializeBlock),
    destroy: async () => { await editor.destroy(); root.remove(); },
  };
}

/** Position just inside the first textblock whose text includes `needle`. */
function posOf(doc, needle) {
  let hit = null;
  doc.descendants((node, pos) => {
    if (hit !== null) return false;
    if (node.isTextblock && node.textContent.includes(needle)) { hit = pos + 1 + node.textContent.indexOf(needle); return false; }
    return true;
  });
  assert.ok(hit !== null, `textblock containing ${JSON.stringify(needle)}`);
  return hit;
}

const fixtureFiles = fs.readdirSync(fixtures).filter((f) => f.endsWith(".md") && f !== "unmappable.md").sort();
const read = (f) => fs.readFileSync(path.join(fixtures, f), "utf8");

test("every format command is a no-op when the view is not editable (all fixtures)", async () => {
  for (const f of fixtureFiles) {
    const text = read(f);
    const d = await open(text);
    d.view.setProps({ editable: () => false });
    for (const cmd of FORMAT_COMMANDS) {
      assert.equal(d.format(cmd), false, `${f}: ${cmd}`);
    }
    assert.equal(d.view.state.doc, d.baseline, `${f}: doc object untouched`);
    assert.equal(d.save(), text, f);
    await d.destroy();
  }
});

test("unknown commands do nothing", async () => {
  const d = await open("# Title\n\nText\n");
  for (const cmd of ["", "H1", "bolder", "constructor", "__proto__", null, 3]) assert.equal(d.format(cmd), false, String(cmd));
  assert.equal(d.view.state.doc, d.baseline);
  await d.destroy();
});

test("setting a block to the type it already has changes nothing", async () => {
  const text = "# One\n\n## Two\n\n### Three\n\nBody text\n";
  const d = await open(text);
  const cases = [["One", "h1"], ["Two", "h2"], ["Three", "h3"], ["Body", "body"]];
  for (const [needle, cmd] of cases) {
    d.select(posOf(d.view.state.doc, needle));
    assert.equal(d.format(cmd), false, cmd);
  }
  assert.equal(d.view.state.doc, d.baseline);
  assert.equal(d.save(), text);
  await d.destroy();
});

test("toggle commands applied twice save byte-identical (all fixtures)", async () => {
  for (const f of fixtureFiles) {
    const text = read(f);
    const d = await open(text);
    // First top-level paragraph with some text.
    let target = null;
    let needle = "";
    d.view.state.doc.forEach((node, pos) => {
      if (!target && node.type.name === "paragraph" && node.textContent.length > 3) { target = pos + 1; needle = node.textContent.slice(0, 12); }
    });
    if (!target) { await d.destroy(); continue; }
    for (const cmd of ["bold", "italic", "strike", "code"]) {
      d.select(target, target + 3);
      assert.equal(d.format(cmd), true, `${f}: ${cmd} on`);
      d.select(target, target + 3);
      d.format(cmd);
    }
    assert.equal(d.save(), text, `${f}: marks`);
    for (const cmd of ["quote", "bullet", "ordered", "task"]) {
      d.select(posOf(d.view.state.doc, needle) + 1);
      assert.equal(d.format(cmd), true, `${f}: ${cmd} on`);
      assert.notEqual(d.save(), text, `${f}: ${cmd} changed the file`);
      d.select(posOf(d.view.state.doc, needle) + 1);
      assert.equal(d.format(cmd), true, `${f}: ${cmd} off`);
      assert.equal(d.save(), text, `${f}: ${cmd} on/off`);
    }
    assert.equal(d.save(), text, f);
    await d.destroy();
  }
});

test("heading then body returns the paragraph to its original bytes", async () => {
  const text = "Intro line\n\nSecond   paragraph with  spacing\n";
  const d = await open(text);
  d.select(posOf(d.view.state.doc, "Second"));
  assert.equal(d.format("h2"), true);
  assert.equal(d.save(), "Intro line\n\n## Second   paragraph with  spacing\n");
  assert.equal(d.format("body"), true);
  assert.equal(d.save(), text);
  await d.destroy();
});

test("format commands change only the targeted block", async () => {
  const text = "# Notes\n\n* star item\n* second\n\nPara one.\n\nPara two.\n\n| a | b |\n|---|---|\n| 1 | 2 |\n";
  const cases = {
    h1: "# Para one.",
    h3: "### Para one.",
    bullet: "* Para one.",
    ordered: "1. Para one.",
    task: "* [ ] Para one.",
    quote: "> Para one.",
    codeblock: "```\nPara one.\n```",
  };
  for (const [cmd, expected] of Object.entries(cases)) {
    const d = await open(text);
    d.select(posOf(d.view.state.doc, "Para one"));
    assert.equal(d.format(cmd), true, cmd);
    const saved = d.save();
    assert.ok(saved.includes(expected), `${cmd}: ${JSON.stringify(saved)}`);
    // Everything except the targeted paragraph is the original text.
    const rest = text.replace("Para one.", "").split("\n").filter(Boolean);
    for (const line of rest) assert.ok(saved.includes(line), `${cmd} kept ${line}`);
    await d.destroy();
  }
});

test("table and divider insert after the current block and never split it", async () => {
  const text = "First paragraph here.\n\nLast.\n";
  for (const cmd of ["table", "divider"]) {
    const d = await open(text);
    d.select(posOf(d.view.state.doc, "paragraph"));
    assert.equal(d.format(cmd), true, cmd);
    const saved = d.save();
    assert.ok(saved.startsWith("First paragraph here.\n\n"), `${cmd}: ${JSON.stringify(saved)}`);
    assert.ok(saved.endsWith("Last.\n"), cmd);
    if (cmd === "table") assert.match(saved, /\|.*\|.*\|.*\|\n\| *:?-+/);
    else assert.match(saved, /\n\n(---|\*\*\*|___)\n\n/);
    await d.destroy();
  }
});

test("codeblock toggles back to the paragraph", async () => {
  const text = "Alpha\n\nBeta line\n";
  const d = await open(text);
  d.select(posOf(d.view.state.doc, "Beta"));
  assert.equal(d.format("codeblock"), true);
  assert.equal(d.view.state.doc.child(1).type.name, "code_block");
  assert.equal(d.format("codeblock"), true);
  assert.equal(d.save(), text);
  await d.destroy();
});

test("codeblock refuses where it cannot convert cleanly", async () => {
  const text = "- first item\n- second\n\nSee [[Target|label]] here\n\n![pic](a.png)\n";
  const d = await open(text);
  for (const needle of ["first item", "See", ""]) {
    if (needle) d.select(posOf(d.view.state.doc, needle));
    else d.select(d.view.state.doc.content.size - 2);
    assert.equal(d.format("codeblock"), false, needle || "image paragraph");
  }
  assert.equal(d.view.state.doc, d.baseline);
  assert.equal(d.save(), text);
  await d.destroy();
});

test("outline numbers H1 to H3 only and reads wikilink labels", async () => {
  const d = await open("# Top\n\n#### Deep\n\n## Second [[Target|Label]] **bold**\n\n> ### Quoted\n\n###### Skip\n\n###   \n");
  assert.deepEqual(outline(d.view.state.doc), [
    { level: 1, text: "Top", index: 0 },
    { level: 2, text: "Second Label bold", index: 1 },
    { level: 3, text: "Quoted", index: 2 },
    { level: 3, text: "", index: 3 },
  ]);
  await d.destroy();
});

test("plainText strips syntax; stats count words, chars and reading time", async () => {
  const md = [
    "# Title *here*",
    "",
    "A [link](https://example.com/x) and [https://example.com](https://example.com), `code`, [[Page|label]], <someone@example.com>.",
    "",
    "- one",
    "  - nested",
    "- [x] done",
    "",
    "3. three",
    "4. four",
    "",
    "> quoted **text**",
    "",
    "```js",
    "const a = 1",
    "```",
    "",
    "| h1 | h2 |",
    "|----|----|",
    "| c1 | c2 |",
    "",
    "---",
    "",
    "![alt text](img.png)",
    "",
  ].join("\n");
  const d = await open(md);
  const text = plainText(d.view.state.doc);
  assert.equal(
    text,
    [
      "Title here",
      "",
      "A link (https://example.com/x) and https://example.com, code, label, someone@example.com.",
      "",
      "- one",
      "  - nested",
      "[x] done",
      "",
      "3. three",
      "4. four",
      "",
      "  quoted text",
      "",
      "const a = 1",
      "",
      "h1\th2",
      "c1\tc2",
      "",
      "alt text",
      "",
    ].join("\n"),
  );
  assert.doesNotMatch(text, /[*`#>|]|\[\[|\]\(/);
  const s = stats(d.view.state.doc);
  assert.ok(s.words > 20 && s.words < 40, JSON.stringify(s));
  assert.equal(s.readingMinutes, 1);
  await d.destroy();
  const empty = await open("");
  assert.equal(plainText(empty.view.state.doc), "");
  assert.deepEqual(stats(empty.view.state.doc), { words: 0, chars: 0, readingMinutes: 0 });
  await empty.destroy();
  const words = await open("don't stop well-known 12 x\n");
  assert.deepEqual(stats(words.view.state.doc), { words: 5, chars: 26, readingMinutes: 1 });
  await words.destroy();
});

test("exportHTML: links and images hiding a scheme behind control characters are dropped", async () => {
  const md = [
    "[tab](<java&#9;script:alert(1)>) [nl](<java&#10;script:alert(2)>) [cr](<java&#13;script:alert(3)>) [nul](<java&#0;script:alert(4)>)",
    "",
    "[lead](<&#1;javascript:alert(5)>) [vb](vbscript:msgbox) [data](data:text/html,x) [bs](<\\\\evil.example/x>)",
    "",
    "[ok](https://example.com/a) [rel](my%20notes.md) [frag](#top)",
    "",
    "![t](<java&#9;script:alert(6)>) ![ok](pics/c.png)",
    "",
  ].join("\n");
  const d = await open(md);
  const html = exportHTML(d.view.state.doc, { fileName: "x.md", document });
  for (const bad of ["script:", "vbscript", "data:text", "evil.example"]) assert.doesNotMatch(html, new RegExp(`(href|src)="[^"]*${bad}`, "i"), bad);
  assert.doesNotMatch(html, /(href|src)="[^"]*[\u0000-\u001f]/);
  assert.match(html, /href="https:\/\/example\.com\/a"/);
  assert.match(html, /href="my%20notes\.md"/);
  assert.match(html, /href="#top"/);
  assert.match(html, /src="pics\/c\.png"/);
  await d.destroy();
});

test("exportHTML: attribute values never carry a raw < or >, and absolute image paths are dropped", async () => {
  const md = [
    "![x><iframe src=file:///etc/hosts></iframe>](ok.png \"t><link href=file:///etc/hosts>\")",
    "",
    "![abs](/Users/someone/secret.png) ![abs2](/etc/x.png) ![rel](pics/ok.png)",
    "",
    "[t](https://example.com/a?b=<c>)",
    "",
  ].join("\n");
  const d = await open(md);
  const html = exportHTML(d.view.state.doc, { fileName: "x.md", document });
  const body = html.slice(html.indexOf("<body>"));
  // Every '<' in the body starts a real tag of the allowed set; quoted values hold no angle brackets.
  for (const m of body.matchAll(/="([^"]*)"/g)) assert.doesNotMatch(m[1], /[<>]/, m[1]);
  assert.doesNotMatch(body, /<(iframe|link|object|embed|script|base)\b/i);
  assert.doesNotMatch(body, /src="\//);
  assert.match(body, /src="pics\/ok\.png"/);
  assert.match(body, /src="ok\.png"/);
  await d.destroy();
});

test("exportHTML: standalone, light, no scripts, no handlers, no remote resources", async () => {
  const md = [
    "# Export <test>",
    "",
    "<script>alert(1)</script>",
    "",
    '<img src="x" onerror="alert(2)">',
    "",
    "[bad](javascript:alert(3)) [ok](https://example.com) [mail](mailto:a@example.com) [rel](notes/other.md) [frag](#export-test)",
    "",
    "![remote](https://example.com/a.png) ![proto](//example.com/b.png) ![local](pics/c.png) ![file](file:///etc/hosts)",
    "",
    "- [ ] open task",
    "- [x] done task",
    "",
    "| a | b |",
    "|:--|--:|",
    "| 1 | 2 |",
    "",
    "```js",
    "if (a < b) { run('</script>') }",
    "```",
    "",
    "Wiki [[Target|label]].",
    "",
  ].join("\n");
  const d = await open(md);
  const html = exportHTML(d.view.state.doc, { fileName: "notes.md", document });
  assert.ok(html.startsWith("<!doctype html>"));
  assert.match(html, /<title>Export &lt;test&gt;<\/title>/);
  assert.doesNotMatch(html, /<script/i);
  // Raw HTML survives only as escaped text: no live handler attribute anywhere.
  assert.doesNotMatch(html.replace(/&lt;[^]*?&gt;/g, ""), /\son[a-z]+\s*=/i);
  assert.match(html, /&lt;img src="x" onerror="alert\(2\)"&gt;/);
  assert.doesNotMatch(html, /href="javascript:/i);
  assert.doesNotMatch(html, /<link|@import|url\(|var\(--/i);
  assert.doesNotMatch(html, /src="(https?:)?\/\//i);
  assert.doesNotMatch(html, /file:/i);
  assert.doesNotMatch(html, /prefers-color-scheme|contenteditable|data-/i);
  assert.match(html, /href="https:\/\/example\.com"/);
  assert.match(html, /href="mailto:a@example\.com"/);
  assert.match(html, /href="notes\/other\.md"/);
  assert.match(html, /src="pics\/c\.png"/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /<input type="checkbox" disabled="">/);
  assert.match(html, /<input type="checkbox" disabled="" checked="">/);
  assert.match(html, /<div class="mdv-table"><table>/);
  assert.match(html, /<span class="mdv-wikilink" title="Target">label<\/span>/);
  // Light palette literal values from theme.css.
  const tokens = lightTokens();
  assert.equal(tokens.get("--mdv-bg"), "#ffffff");
  assert.ok(exportStylesheet().includes(tokens.get("--mdv-accent-ink")));
  // Parses back as a document with no script elements.
  const parsed = new JSDOM(html).window.document;
  assert.equal(parsed.querySelectorAll("script, link, iframe, object, embed").length, 0);
  assert.equal(parsed.querySelectorAll("style").length, 1);
  assert.equal(parsed.querySelectorAll("img").length, 1);
  for (const el of parsed.querySelectorAll("*")) {
    for (const attr of el.attributes) assert.doesNotMatch(attr.name, /^on/i, `${el.tagName} ${attr.name}`);
  }
  await d.destroy();
});

test("exportHTML of every fixture has no script and keeps the text", async () => {
  for (const f of fixtureFiles) {
    const d = await open(read(f));
    const html = exportHTML(d.view.state.doc, { fileName: f, document });
    assert.doesNotMatch(html, /<script/i, f);
    const parsed = new JSDOM(html).window.document;
    assert.equal(parsed.querySelectorAll("script").length, 0, f);
    for (const el of parsed.querySelectorAll("*")) {
      for (const attr of el.attributes) assert.doesNotMatch(attr.name, /^on/i, `${f}: ${el.tagName} ${attr.name}`);
    }
    const words = plainText(d.view.state.doc).split(/\s+/).filter((w) => /^[A-Za-z]{4,}$/.test(w)).slice(0, 20);
    for (const w of words) assert.ok(parsed.body.textContent.includes(w), `${f}: ${w}`);
    await d.destroy();
  }
  assert.match(exportHTML(null, { document }), /<title>Untitled<\/title>/);
});
