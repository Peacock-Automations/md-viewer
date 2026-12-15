// Fidelity layer tests: node --test web/test/fidelity.test.mjs
//
// web/package.json is "type": "commonjs", so Node cannot import the
// TypeScript sources directly. They are bundled with esbuild (dependencies
// left external, so Milkdown is the same instance the test uses) into
// web/node_modules/.cache/mdv/, which is gitignored and resolves the
// bare imports through web/node_modules.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import * as esbuild from "esbuild";

const here = path.dirname(fileURLToPath(import.meta.url));
const web = path.resolve(here, "..");
const fixtures = path.join(here, "fixtures");
const outdir = path.join(web, "node_modules/.cache/mdv");

await esbuild.build({
  entryPoints: [path.join(web, "src/fidelity.ts"), path.join(web, "src/wikilink.ts")],
  outdir,
  bundle: true,
  format: "esm",
  platform: "node",
  packages: "external",
  outExtension: { ".js": ".mjs" },
  logLevel: "error",
});

const dom = new JSDOM("<!doctype html><div id=app></div>", { pretendToBeVisual: true });
for (const k of ["window", "document", "navigator", "Node", "HTMLElement", "Element", "DOMParser", "MutationObserver", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame", "Text", "DocumentFragment", "Range", "Selection", "KeyboardEvent", "MouseEvent", "Event", "CustomEvent", "InputEvent", "FocusEvent"]) {
  try { globalThis[k] = dom.window[k]; } catch {}
}

const { splitFrontmatter, createSnapshot, serializeWithSnapshot, diff } = await import(path.join(outdir, "fidelity.mjs"));
const { wikilink } = await import(path.join(outdir, "wikilink.mjs"));
const { Editor, rootCtx, defaultValueCtx, editorViewCtx, serializerCtx } = await import("@milkdown/kit/core");
const { commonmark } = await import("@milkdown/kit/preset/commonmark");
const { gfm } = await import("@milkdown/kit/preset/gfm");
const { trailing } = await import("@milkdown/kit/plugin/trailing");

/** Open `text` like the app does: split frontmatter, load the body, snapshot it. */
async function open(text, { settle = true } = {}) {
  const { bom, frontmatter, body } = splitFrontmatter(text);
  const root = document.createElement("div");
  document.body.appendChild(root);
  const editor = await Editor.make()
    .config((ctx) => { ctx.set(rootCtx, root); ctx.set(defaultValueCtx, body); })
    .use(commonmark).use(gfm).use(trailing).use(wikilink)
    .create();
  const view = editor.action((ctx) => ctx.get(editorViewCtx));
  // An empty transaction lets appendTransaction plugins (trailing paragraph)
  // run, as the first user interaction would.
  if (settle) view.dispatch(view.state.tr);
  const snap = createSnapshot(body, view.state.doc);
  const serializeBlock = editor.action((ctx) => ctx.get(serializerCtx));
  return {
    view,
    snap,
    body,
    frontmatter,
    serializeBlock,
    save: () => bom + frontmatter + serializeWithSnapshot(snap, view.state.doc, serializeBlock),
    destroy: async () => { await editor.destroy(); root.remove(); },
  };
}

/** Top-level node index + position of the first block whose text includes `needle`. */
function findBlock(doc, needle) {
  let hit = null;
  doc.forEach((node, pos, index) => { if (!hit && node.textContent.includes(needle)) hit = { node, pos, index }; });
  assert.ok(hit, `block containing ${JSON.stringify(needle)}`);
  return hit;
}

const fixtureFiles = fs.readdirSync(fixtures).filter((f) => f.endsWith(".md") && f !== "unmappable.md").sort();

// (1) No-edit save is byte-identical.
for (const f of fixtureFiles) {
  test(`no-edit save is identical: ${f}`, async () => {
    const text = fs.readFileSync(path.join(fixtures, f), "utf8");
    const d = await open(text);
    assert.ok(d.snap, "mappable");
    assert.equal(d.save(), text);
    await d.destroy();
  });
}

test("no-edit save is identical with CRLF line endings", async () => {
  for (const f of fixtureFiles) {
    const text = fs.readFileSync(path.join(fixtures, f), "utf8").replace(/\n/g, "\r\n");
    const d = await open(text);
    assert.ok(d.snap, `mappable: ${f}`);
    assert.equal(d.save(), text, f);
    await d.destroy();
  }
});

test("snapshot taken before the trailing paragraph is appended still saves identically", async () => {
  const text = "# Ends with a list\n\n- a\n- b\n";
  const d = await open(text, { settle: false });
  assert.ok(d.snap);
  d.view.dispatch(d.view.state.tr); // trailing plugin appends an empty paragraph now
  assert.equal(d.view.state.doc.childCount, 3);
  assert.equal(d.save(), text);
  await d.destroy();
});

test("empty and blank documents", async () => {
  for (const text of ["", "\n", "\n\n\n"]) {
    const d = await open(text);
    assert.ok(d.snap, JSON.stringify(text));
    assert.equal(d.save(), text);
    await d.destroy();
  }
  const d = await open("");
  d.view.dispatch(d.view.state.tr.insertText("Hello", 1));
  assert.equal(d.save(), "Hello");
  await d.destroy();
});

test("instrument check: Milkdown alone reformats the fixtures", async () => {
  // If Milkdown stopped rewriting these constructs, the identity tests would
  // pass without proving anything about the block patch.
  let rewritten = 0;
  for (const f of fixtureFiles) {
    const d = await open(fs.readFileSync(path.join(fixtures, f), "utf8"));
    if (d.serializeBlock(d.view.state.doc) !== d.body) rewritten++;
    await d.destroy();
  }
  assert.ok(rewritten >= fixtureFiles.length - 1, `${rewritten}/${fixtureFiles.length} rewritten by plain serialization`);
});

// (2) Editing one paragraph changes only that paragraph's lines.
test("editing one paragraph changes only that paragraph", async () => {
  const text = fs.readFileSync(path.join(fixtures, "edit-target.md"), "utf8");
  const d = await open(text);
  const { node, pos } = findBlock(d.view.state.doc, "Edit me please.");
  d.view.dispatch(d.view.state.tr.insertText(" now", pos + node.nodeSize - 2)); // before the final "."
  const out = d.save();
  assert.equal(out, text.replace("Edit me please.", "Edit me please now."));
  await d.destroy();
});

test("editing a paragraph inside a rich fixture leaves every other line alone", async () => {
  for (const [file, needle] of [
    ["links.md", "Escapes:"],
    ["lists.md", "Intro paragraph."],
    ["headings.md", "Duplicate heading"],
  ]) {
    const text = fs.readFileSync(path.join(fixtures, file), "utf8");
    const d = await open(text);
    const { node, pos } = findBlock(d.view.state.doc, needle);
    d.view.dispatch(d.view.state.tr.insertText(" More.", pos + node.nodeSize - 1));
    const out = d.save();
    const a = text.split("\n");
    const b = out.split("\n");
    assert.equal(a.length, b.length, file);
    const changed = a.map((l, i) => (l === b[i] ? -1 : i)).filter((i) => i >= 0);
    assert.equal(changed.length, 1, `${file}: changed lines ${changed}`);
    // The edited paragraph itself is re-serialized by Milkdown, which may
    // normalise its escapes; only check that the edit landed on that line.
    assert.ok(a[changed[0]].includes(needle) && b[changed[0]].endsWith(" More."), `${file}: ${JSON.stringify(b[changed[0]])}`);
    await d.destroy();
  }
});

test("editing a heading keeps a duplicate heading (id suffix shifts) untouched", async () => {
  const text = fs.readFileSync(path.join(fixtures, "headings.md"), "utf8");
  const d = await open(text);
  const { pos } = findBlock(d.view.state.doc, "Setext heading");
  d.view.dispatch(d.view.state.tr.insertText("Title with ", pos + 1)); // now collides with the other ids
  d.view.dispatch(d.view.state.tr);
  const out = d.save();
  // Everything before and after the edited setext heading is byte-identical,
  // including the duplicate "Title with *emphasis*" heading whose id changed.
  const before = text.slice(0, text.indexOf("Setext heading"));
  const after = text.slice(text.indexOf("\n\nSecond setext"));
  assert.ok(out.startsWith(before), "prefix");
  assert.ok(out.endsWith(after), "suffix");
  assert.match(out.slice(before.length, out.length - after.length), /^#+ Title with Setext heading$|^Title with Setext heading\n=+$/);
  await d.destroy();
});

test("editing a table cell keeps an escaped-pipe wikilink verbatim", async () => {
  const text = fs.readFileSync(path.join(fixtures, "tables.md"), "utf8");
  const d = await open(text);
  const { node, pos } = findBlock(d.view.state.doc, "unpadded");
  let cellPos = null;
  node.descendants((n, p) => { if (cellPos == null && n.isText && n.text === "x") cellPos = pos + 1 + p; });
  d.view.dispatch(d.view.state.tr.insertText("x2", cellPos, cellPos + 1));
  const out = d.save();
  assert.match(out, /\[\[note\\\|alias\]\]/);
  // The other two tables are untouched.
  assert.ok(out.startsWith(text.slice(0, text.indexOf("|unpadded"))));
  assert.ok(out.endsWith(text.slice(text.indexOf("Text between tables."))));
  await d.destroy();
});

/** Replace the first text node equal to `old` inside the top-level block containing `needle`. */
function editText(d, needle, old, replacement) {
  const { node, pos } = findBlock(d.view.state.doc, needle);
  let at = null;
  node.descendants((n, p) => { if (at == null && n.isText && n.text === old) at = pos + 1 + p; });
  assert.ok(at != null, `text ${JSON.stringify(old)}`);
  d.view.dispatch(d.view.state.tr.insertText(replacement, at, at + old.length));
}

/** 1-based numbers of the lines that differ (requires equal line counts). */
function changedLines(a, b) {
  const x = a.split("\n"), y = b.split("\n");
  assert.equal(y.length, x.length, "line count");
  return x.flatMap((l, i) => (l === y[i] ? [] : [i + 1]));
}

test("editing one cell of a padded table changes only that row's line", async () => {
  // Non-canonical padding: Milkdown alone would re-pad every row and the delimiter.
  const text = "# T\n\n| Item      | Owner        | Done |\n| --------- | ------------ | ---- |\n| Layout    | Juniper Vale | yes  |\n| Fidelity  | Orin Pell    | no   |\n\nAfter.\n";
  for (const eol of ["\n", "\r\n"]) {
    const src = text.replace(/\n/g, eol);
    const d = await open(src);
    editText(d, "Layout", "Juniper Vale", "Juniper Valx");
    const out = d.save();
    assert.deepEqual(changedLines(src.replace(/\r/g, ""), out.replace(/\r/g, "")), [5]);
    assert.match(out.split(eol)[4], /^\| Layout +\| Juniper Valx \| yes +\|$/);
    assert.equal(out.includes("\r\n"), eol === "\r\n");
    await d.destroy();
  }
});

test("editing a compact table cell and a header cell keeps the other rows", async () => {
  const text = "|a|b|\n|-|-|\n|1|2|\n|3|4|\n";
  const d = await open(text);
  editText(d, "a", "3", "33");
  editText(d, "a", "a", "head");
  const out = d.save();
  assert.deepEqual(changedLines(text, out), [1, 4]);
  assert.equal(out.split("\n")[1], "|-|-|");
  assert.equal(out.split("\n")[2], "|1|2|");
  await d.destroy();
});

test("a table whose shape or alignment changes is re-serialized whole and still reads back", async () => {
  const text = "|a|b|\n|-|-|\n|1|2|\n";
  const d = await open(text);
  const { node, pos } = findBlock(d.view.state.doc, "a");
  // Drop the last body row: row-level patch cannot apply.
  const last = node.child(node.childCount - 1);
  const rowPos = pos + node.nodeSize - 1 - last.nodeSize;
  d.view.dispatch(d.view.state.tr.delete(rowPos, rowPos + last.nodeSize));
  const out = d.save();
  assert.ok(!out.includes("|1|2|") && !out.includes("| 1 | 2 |"));
  assert.match(out, /a.*b/);
  await d.destroy();
});

// (3) Inserting / deleting a block only adds / removes that block.
test("inserting a block adds only that block", async () => {
  const text = fs.readFileSync(path.join(fixtures, "edit-target.md"), "utf8");
  const d = await open(text);
  const { node, pos } = findBlock(d.view.state.doc, "Edit me please.");
  const schema = d.view.state.schema;
  d.view.dispatch(d.view.state.tr.insert(pos + node.nodeSize, schema.nodes.paragraph.create(null, schema.text("Brand new block."))));
  assert.equal(d.save(), text.replace("Edit me please.\n", "Edit me please.\n\nBrand new block.\n"));
  await d.destroy();
});

test("inserting a block at the start and at the end", async () => {
  const text = fs.readFileSync(path.join(fixtures, "leading-blank.md"), "utf8");
  const d = await open(text);
  const schema = d.view.state.schema;
  d.view.dispatch(d.view.state.tr.insert(0, schema.nodes.paragraph.create(null, schema.text("First."))));
  d.view.dispatch(d.view.state.tr.insert(d.view.state.doc.content.size, schema.nodes.paragraph.create(null, schema.text("Last."))));
  assert.equal(d.save(), "\n\nFirst.\n\n# Leading blank lines\n\n\n\nThree blank lines above.\n\nLast.\n\n\n");
  await d.destroy();
});

test("deleting a block removes only that block", async () => {
  const text = fs.readFileSync(path.join(fixtures, "edit-target.md"), "utf8");
  const d = await open(text);
  const { node, pos } = findBlock(d.view.state.doc, "Edit me please.");
  d.view.dispatch(d.view.state.tr.delete(pos, pos + node.nodeSize));
  assert.equal(d.save(), text.replace("Edit me please.\n\n", ""));
  await d.destroy();
});

test("deleting the last block keeps the final-newline state", async () => {
  const text = fs.readFileSync(path.join(fixtures, "no-final-newline.md"), "utf8");
  const d = await open(text);
  const { node, pos } = findBlock(d.view.state.doc, "Last paragraph");
  d.view.dispatch(d.view.state.tr.delete(pos, pos + node.nodeSize));
  assert.equal(d.save(), "# No final newline");
  await d.destroy();
});

test("single-newline gaps: delete keeps the left gap, insert keeps the right gap", async () => {
  let d = await open("# H\nPara one.\n\nPara two.\n");
  let hit = findBlock(d.view.state.doc, "Para one.");
  d.view.dispatch(d.view.state.tr.delete(hit.pos, hit.pos + hit.node.nodeSize));
  assert.equal(d.save(), "# H\nPara two.\n");
  await d.destroy();

  d = await open("Intro:\n- a\n- b\n");
  hit = findBlock(d.view.state.doc, "Intro:");
  const schema = d.view.state.schema;
  d.view.dispatch(d.view.state.tr.insert(hit.pos + hit.node.nodeSize, schema.nodes.paragraph.create(null, schema.text("New."))));
  assert.equal(d.save(), "Intro:\n\nNew.\n- a\n- b\n");
  await d.destroy();
});

// Untouched context with constructs Milkdown would rewrite (setext heading,
// unpadded table, `*` emphasis): a bad seam must not reformat them.
const CONTEXT = "Setext\n===\n\n|a|b|\n|-|-|\n|1|2|\n\n*em* text\n\n";

/** Count top-level blocks of `md` as Milkdown reads it (minus a trailing empty paragraph). */
async function blockCount(md) {
  const d = await open(md);
  const doc = d.view.state.doc;
  const n = doc.childCount - (doc.lastChild.content.size ? 0 : 1);
  await d.destroy();
  return n;
}

// Two adjacent same-type lists cannot stay apart in Markdown without a
// different marker. The editor can hold them (an Enter, Enter, Backspace
// between items splits a list), but on disk they are one list in the
// original marker: never a second list with a new marker.
test("a new list next to an original list joins it with the original marker; context untouched", async () => {
  for (const marker of ["*", "-", "+"]) {
    const text = CONTEXT + `${marker} a\n${marker} b\n\nPara.\n`;
    const d = await open(text);
    const { node, pos } = findBlock(d.view.state.doc, "Para.");
    const schema = d.view.state.schema;
    const list = schema.nodes.bullet_list.create(null, schema.nodes.list_item.create(null, schema.nodes.paragraph.create(null, schema.text("c"))));
    d.view.dispatch(d.view.state.tr.replaceWith(pos, pos + node.nodeSize, list));
    assert.equal(d.save(), CONTEXT + `${marker} a\n${marker} b\n${marker} c\n`, marker);
    await d.destroy();
  }
});

test("deleting the block between two same-marker lists joins them; context untouched", async () => {
  const text = CONTEXT + "- a\n- b\n\nBetween.\n\n- c\n";
  const d = await open(text);
  const { node, pos } = findBlock(d.view.state.doc, "Between.");
  d.view.dispatch(d.view.state.tr.delete(pos, pos + node.nodeSize));
  const out = d.save();
  assert.ok(out.startsWith(CONTEXT), JSON.stringify(out));
  assert.equal(out, CONTEXT + "- a\n- b\n- c\n");
  await d.destroy();
});

test("two source lists with different markers stay byte-identical around an edit elsewhere", async () => {
  const text = "- a\n- b\n\n* c\n\nPara.\n";
  const d = await open(text);
  assert.ok(d.snap);
  const { node, pos } = findBlock(d.view.state.doc, "Para.");
  d.view.dispatch(d.view.state.tr.insertText("Z", pos + node.nodeSize - 1));
  assert.equal(d.save(), "- a\n- b\n\n* c\n\nPara.Z\n");
  await d.destroy();
});

test("an image-only paragraph is mappable and saves identically", async () => {
  const text = "# Pic\n\n![alt](img/a.png)\n\nAfter.\n";
  const d = await open(text);
  assert.ok(d.snap);
  assert.equal(d.save(), text);
  await d.destroy();
});

// (4) Unmappable input returns null.
test("unmappable input returns null", async () => {
  const text = fs.readFileSync(path.join(fixtures, "unmappable.md"), "utf8");
  const d = await open(text);
  assert.equal(d.snap, null);
  await d.destroy();
});

test("snapshot of a mismatched doc returns null", async () => {
  const d = await open("# A\n\nB\n");
  assert.equal(createSnapshot("# A\n\nB\n\nC\n", d.view.state.doc), null);
  assert.equal(createSnapshot("- A\n\nB\n", d.view.state.doc), null);
  await d.destroy();
});

// Frontmatter split.
test("splitFrontmatter", () => {
  assert.deepEqual(splitFrontmatter("---\na: 1\n---\nbody"), { bom: "", frontmatter: "---\na: 1\n---\n", body: "body" });
  assert.deepEqual(splitFrontmatter("---\r\na: 1\r\n---\r\nbody"), { bom: "", frontmatter: "---\r\na: 1\r\n---\r\n", body: "body" });
  assert.deepEqual(splitFrontmatter("---\na: 1\n---"), { bom: "", frontmatter: "---\na: 1\n---", body: "" });
  assert.deepEqual(splitFrontmatter("---\n---\nbody"), { bom: "", frontmatter: "---\n---\n", body: "body" });
  assert.deepEqual(splitFrontmatter("# no\n---\na\n---\n"), { bom: "", frontmatter: "", body: "# no\n---\na\n---\n" });
  assert.deepEqual(splitFrontmatter("\n---\na\n---\n"), { bom: "", frontmatter: "", body: "\n---\na\n---\n" });
  // A UTF-8 BOM (decoded as U+FEFF) is split off before the frontmatter fence.
  assert.deepEqual(splitFrontmatter("\uFEFF---\na: 1\n---\nbody"), { bom: "\uFEFF", frontmatter: "---\na: 1\n---\n", body: "body" });
  assert.deepEqual(splitFrontmatter("\uFEFF# H\n"), { bom: "\uFEFF", frontmatter: "", body: "# H\n" });
});

// A leading BOM must neither make the file unmappable nor be lost on save.
test("BOM files are mappable, save identically, and keep BOM + frontmatter on edit", async () => {
  const cases = [
    ["\uFEFF---\ntitle: a\n---\n# H\n\nPara.\n", "Para.Z\n"],
    ["\uFEFF# Heading\n\nPara.\n", "Para.Z\n"],
    ["\uFEFF---\r\ntitle: a\r\n---\r\n# H\r\n\r\nPara.\r\n", "Para.Z\r\n"],
  ];
  for (const [text, tail] of cases) {
    const d = await open(text);
    assert.ok(d.snap, `mappable: ${JSON.stringify(text)}`);
    assert.equal(d.save(), text);
    const { node, pos } = findBlock(d.view.state.doc, "Para.");
    d.view.dispatch(d.view.state.tr.insertText("Z", pos + node.nodeSize - 1));
    const out = d.save();
    assert.equal(out, text.replace(/Para\.(\r?\n)$/, tail), JSON.stringify(text));
    assert.ok(out.startsWith("\uFEFF"));
    await d.destroy();
  }
});

// Edits far apart in a large document must not need O(n*m) memory or time.
test("edits at both ends of a 20k-block document save fast and change only those blocks", async () => {
  const count = 20000;
  const paras = Array.from({ length: count }, (_, i) => `Paragraph number ${i} with some text.`);
  const text = paras.join("\n\n") + "\n";
  const d = await open(text);
  assert.ok(d.snap);
  const first = findBlock(d.view.state.doc, "Paragraph number 0 ");
  d.view.dispatch(d.view.state.tr.insertText("A", first.pos + first.node.nodeSize - 1));
  const last = d.view.state.doc.child(count - 1);
  let lastPos = 0;
  d.view.state.doc.forEach((n, p, i) => { if (i === count - 1) lastPos = p; });
  d.view.dispatch(d.view.state.tr.insertText("B", lastPos + last.nodeSize - 1));
  const t0 = performance.now();
  const out = d.save();
  const ms = performance.now() - t0;
  const expected = paras.map((p, i) => (i === 0 ? p + "A" : i === count - 1 ? p + "B" : p)).join("\n\n") + "\n";
  assert.equal(out, expected);
  assert.ok(ms < 5000, `save took ${ms.toFixed(0)} ms`);
  await d.destroy();
});

// The block diff is a minimal alignment: compare with a reference LCS.
test("block diff is a valid, minimal alignment (randomized against LCS)", () => {
  const lcs = (a, b) => {
    const dp = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
    for (let i = a.length - 1; i >= 0; i--)
      for (let j = b.length - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    return dp[0][0];
  };
  let seed = 7;
  const rand = (n) => ((seed = (seed * 1103515245 + 12345) % 2147483648) % n);
  for (let t = 0; t < 3000; t++) {
    const gen = () => Array.from({ length: rand(12) }, () => "abcd"[rand(4)]);
    const a = gen();
    const b = gen();
    let i = 0, j = 0, keeps = 0;
    for (const op of diff(a, b)) {
      if (op.k === "keep") { assert.ok(op.o === i && op.c === j && a[i] === b[j]); i++; j++; keeps++; }
      else if (op.k === "del") { assert.equal(op.o, i); i++; }
      else { assert.equal(op.c, j); j++; }
    }
    assert.deepEqual([i, j, keeps], [a.length, b.length, lcs(a, b)], JSON.stringify([a, b]));
  }
});

// Beyond the edit budget the diff pairs blocks by position: still correct output.
test("a document with thousands of changed blocks still saves correctly", async () => {
  const count = 2600;
  const text = Array.from({ length: count }, (_, i) => `P${i}.`).join("\n\n") + "\n";
  const d = await open(text);
  assert.ok(d.snap);
  let tr = d.view.state.tr;
  // Edit every block (more than MAX_EDITS / 2 changed blocks), back to front so positions stay valid.
  const spots = [];
  d.view.state.doc.forEach((n, p) => spots.push(p + n.nodeSize - 1));
  for (const at of spots.reverse()) tr = tr.insertText("x", at);
  d.view.dispatch(tr);
  const out = d.save();
  assert.equal(out, Array.from({ length: count }, (_, i) => `P${i}.x`).join("\n\n") + "\n");
  await d.destroy();
});

// Wikilinks render as a span and serialize verbatim even through Milkdown's own serializer.
test("wikilinks are inline nodes rendered as span.mdv-wikilink", async () => {
  const d = await open("See [[a]] and [[b|label]].\n");
  const spans = [...d.view.dom.querySelectorAll("span.mdv-wikilink")];
  assert.deepEqual(spans.map((s) => s.textContent), ["a", "label"]);
  assert.deepEqual(spans.map((s) => s.dataset.target), ["a", "b"]);
  const { node, pos } = findBlock(d.view.state.doc, "See");
  d.view.dispatch(d.view.state.tr.insertText(" Edited", pos + node.nodeSize - 1));
  assert.equal(d.save(), "See [[a]] and [[b|label]]. Edited\n");
  await d.destroy();
});

// ---------------------------------------------------------------------------
// List items (round-1 regression: a list under "## Who Is ...?" came back split,
// the tail re-serialized as a new "*" list with "<email>" autolinks).

const PROFILE = (m) => `# Notes\n\n## Who Is Orin Pell?\n\n${m} **Full-stack developer**, gardener, harbor pilot\n${m} **Email**: orin.pell@example.com\n${m} Based in **North Coast** (Harbor &amp; Town / ~Lantern Bay~)\n${m} **MBA student** at Sample U\n\n### Next\n\nText.\n`;

/** The bullet list (top-level node + pos) of the PROFILE doc. */
function profileList(d) {
  let hit = null;
  d.view.state.doc.forEach((n, p) => { if (!hit && n.type.name === "bullet_list") hit = { node: n, pos: p }; });
  assert.ok(hit);
  return hit;
}

test("list split in two adjacent lists (Enter, Enter, Backspace) saves as the original list", async () => {
  for (const m of ["-", "*", "+"]) {
    const text = PROFILE(m);
    const d = await open(text);
    const { node, pos } = profileList(d);
    // Same document state as the keystrokes leave: list[item 1] + list[items 2..n].
    const first = node.copy(node.content.cut(0, node.child(0).nodeSize));
    const rest = node.copy(node.content.cut(node.child(0).nodeSize));
    d.view.dispatch(d.view.state.tr.replaceWith(pos, pos + node.nodeSize, [first, rest]));
    assert.equal(d.view.state.doc.child(2).type.name, "bullet_list");
    assert.equal(d.view.state.doc.child(3).type.name, "bullet_list");
    assert.equal(d.save(), text, m);
    await d.destroy();
  }
});

test("type then delete inside a list item saves byte-identical", async () => {
  const text = PROFILE("-");
  const d = await open(text);
  const { node, pos } = findBlock(d.view.state.doc, "orin.pell");
  let at = null;
  node.descendants((n, p) => { if (at == null && n.isText && n.text.includes("orin.pell")) at = pos + 1 + p; });
  d.view.dispatch(d.view.state.tr.insertText("s", at));
  d.view.dispatch(d.view.state.tr.delete(at, at + 1));
  assert.equal(d.save(), text);
  await d.destroy();
});

test("a one-character edit in item 2 changes only that line: marker, tightness, bare email kept", async () => {
  for (const m of ["-", "*", "+"]) {
    const text = PROFILE(m);
    const d = await open(text);
    editText(d, "orin.pell", "Email", "Emails");
    const out = d.save();
    assert.deepEqual(changedLines(text, out), [6], m);
    assert.equal(out.split("\n")[5], `${m} **Emails**: orin.pell@example.com`, m);
    await d.destroy();
  }
});

test("a character typed right before the bare email keeps the link it was (no silent retarget)", async () => {
  const text = PROFILE("-");
  const d = await open(text);
  const { node, pos } = findBlock(d.view.state.doc, "orin.pell");
  let at = null;
  node.descendants((n, p) => { if (at == null && n.isText && n.text === "orin.pell@example.com") at = pos + 1 + p; });
  d.view.dispatch(d.view.state.tr.insertText("s", at));
  const out = d.save();
  assert.deepEqual(changedLines(text, out), [6]);
  // Writing "sorin.pell@..." bare would make a different address the link.
  assert.equal(out.split("\n")[5], "- **Email**: s<orin.pell@example.com>");
  await d.destroy();
});

test("a new item (Enter at the end of an item) takes the list's marker and stays tight", async () => {
  const text = PROFILE("-");
  const d = await open(text);
  const { node, pos } = profileList(d);
  const schema = d.view.state.schema;
  const item = schema.nodes.list_item.create(node.child(1).attrs, schema.nodes.paragraph.create(null, schema.text("New item")));
  const after2 = pos + 1 + node.child(0).nodeSize + node.child(1).nodeSize;
  d.view.dispatch(d.view.state.tr.insert(after2, item));
  const out = d.save();
  const lines = text.split("\n");
  lines.splice(6, 0, "- New item");
  assert.equal(out, lines.join("\n"));
  await d.destroy();
});

test("deleting an item removes only its line", async () => {
  const text = PROFILE("*");
  const d = await open(text);
  const { node, pos } = profileList(d);
  const at = pos + 1 + node.child(0).nodeSize;
  d.view.dispatch(d.view.state.tr.delete(at, at + node.child(1).nodeSize));
  assert.equal(d.save(), text.replace("* **Email**: orin.pell@example.com\n", ""));
  await d.destroy();
});

test("ordered and nested lists: an edit keeps numbering, delimiter and untouched nested items", async () => {
  const text = "Intro.\n\n3) first\n4) second item\n   - nested *kept*\n5) third\n\nEnd.\n";
  const d = await open(text);
  editText(d, "first", "first", "firsT");
  const out = d.save();
  assert.equal(out, text.replace("3) first", "3) firsT"));
  await d.destroy();
});

test("a loose list stays loose after an item edit", async () => {
  const text = "- one\n\n- two\n\n- three\n";
  const d = await open(text);
  editText(d, "two", "two", "twO");
  assert.equal(d.save(), "- one\n\n- twO\n\n- three\n");
  await d.destroy();
});

test("an edited paragraph keeps its bare URL and email spelling", async () => {
  const text = "Write to a@example.com or see https://example.com/x today.\n\nOther <b@example.com>.\n";
  const d = await open(text);
  editText(d, "today", " today.", " now.");
  editText(d, "Other", "Other ", "Another ");
  assert.equal(d.save(), "Write to a@example.com or see https://example.com/x now.\n\nAnother <b@example.com>.\n");
  await d.destroy();
});

// ---------------------------------------------------------------------------
// Wikilinks from the DOM (paste) are never trusted.

const { DOMParser: PMDOMParser } = await import("@milkdown/kit/prose/model");

/** Parse `html` as a paste would, then serialize it with Milkdown's own serializer. */
async function pasteAndSerialize(html) {
  const d = await open("x\n");
  const holder = document.createElement("div");
  holder.innerHTML = html;
  const slice = PMDOMParser.fromSchema(d.view.state.schema).parseSlice(holder);
  d.view.dispatch(d.view.state.tr.replaceWith(0, d.view.state.doc.content.size, slice.content));
  const out = d.serializeBlock(d.view.state.doc);
  const wl = [];
  d.view.state.doc.descendants((n) => { if (n.type.name === "wikilink") wl.push(n.attrs); });
  await d.destroy();
  return { out, wl };
}

test("pasted wikilink with a malicious data-raw cannot inject markdown", async () => {
  const evil = "[[ok]]\n\n# Injected\n\n<script>alert(1)</script>";
  const { out, wl } = await pasteAndSerialize(`<p>See <span class="mdv-wikilink" data-target="ok" data-raw="${evil.replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;")}">ok</span> now</p>`);
  assert.deepEqual(wl.map((a) => a.raw), ["[[ok]]"]);
  assert.ok(!out.includes("Injected") && !out.includes("<script"), JSON.stringify(out));
  assert.match(out, /See \[\[ok\]\] now/);
});

test("pasted wikilink whose data-raw names another target is rebuilt from target/label", async () => {
  const { out, wl } = await pasteAndSerialize('<p><span class="mdv-wikilink" data-target="a" data-label="b" data-raw="[[evil|b]]">b</span></p>');
  assert.deepEqual(wl.map((a) => a.raw), ["[[a|b]]"]);
  assert.match(out, /\[\[a\|b\]\]/);
});

test("pasted wikilink with an unsafe target becomes escaped text, not raw markup", async () => {
  const { out, wl } = await pasteAndSerialize('<p><span class="mdv-wikilink" data-target="&lt;img src=x onerror=alert(1)&gt;">t</span></p>');
  assert.equal(wl.length, 0);
  assert.ok(!out.includes("<img"), JSON.stringify(out));
});

test("a wikilink node with a tampered raw attr serializes as escaped text", async () => {
  const d = await open("See [[a]].\n");
  let at = null;
  d.view.state.doc.descendants((n, p) => { if (n.type.name === "wikilink") at = p; });
  d.view.dispatch(d.view.state.tr.setNodeMarkup(at, null, { raw: "</p>\n\n# x", target: "a", label: null }));
  const out = d.serializeBlock(d.view.state.doc);
  assert.ok(!out.includes("# x") && !out.includes("</p>"), JSON.stringify(out));
  await d.destroy();
});

test("own wikilink spans (including the table \\| spelling) paste back verbatim", async () => {
  const { wl } = await pasteAndSerialize('<p><span class="mdv-wikilink" data-target="note" data-label="alias" data-raw="[[note\\|alias]]">alias</span></p>');
  assert.deepEqual(wl.map((a) => a.raw), ["[[note\\|alias]]"]);
});

// (The editor serializes an empty paragraph as "<br />" in the app; this
// harness writes it as nothing, so the new block here has text.)
test("list split around a new block (Enter, Enter + typing / Shift-Tab) keeps every untouched item's source line", async () => {
  for (const m of ["*", "-"]) {
    const text = PROFILE(m);
    const itemLines = text.split("\n").slice(4, 8);
    for (const shape of ["new paragraph", "lifted item"]) {
      const d = await open(text);
      const { node, pos } = profileList(d);
      const schema = d.view.state.schema;
      const first = node.copy(node.content.cut(0, node.child(0).nodeSize));
      const restFrom = node.child(0).nodeSize + (shape === "lifted item" ? node.child(1).nodeSize : 0);
      const rest = node.copy(node.content.cut(restFrom));
      const middle = shape === "lifted item" ? node.child(1).child(0) : schema.nodes.paragraph.create(null, schema.text("Between."));
      d.view.dispatch(d.view.state.tr.replaceWith(pos, pos + node.nodeSize, [first, middle, rest]));
      const out = d.save();
      const label = `${m} ${shape}: ${JSON.stringify(out)}`;
      // Every original item line is still there, byte for byte (marker, bare email).
      for (const line of shape === "lifted item" ? [itemLines[0], ...itemLines.slice(2)] : itemLines) assert.ok(out.includes(line + "\n"), label);
      assert.ok(!out.includes("<orin.pell@example.com>"), label);
      if (shape === "lifted item") assert.ok(out.includes("\n**Email**: orin.pell@example.com\n"), label);
      assert.ok(out.startsWith("# Notes\n\n## Who Is Orin Pell?\n\n") && out.endsWith("\n\n### Next\n\nText.\n"), label);
      await d.destroy();
    }
  }
});

test("nested lists: editing a nested item or a parent's text changes only that line", async () => {
  // 4-space nested indent and "~one tilde~" are both rewritten by Milkdown when serialized.
  const text = "- a\n- b\n    * nested one\n    * nested ~two~\n- c\n";
  for (const [old, line] of [["nested one", 3], ["b", 2]]) {
    const d = await open(text);
    let at = null;
    d.view.state.doc.descendants((n, p) => { if (at == null && n.isText && n.text === old) at = p + old.length; });
    d.view.dispatch(d.view.state.tr.insertText("Q", at));
    const out = d.save();
    assert.deepEqual(changedLines(text, out), [line], JSON.stringify(out));
    assert.equal(out.split("\n")[line - 1], text.split("\n")[line - 1] + "Q");
    await d.destroy();
  }
});

test("Tab in item 2 (sink into item 1): other items keep their lines, the email stays bare", async () => {
  const text = PROFILE("-");
  const d = await open(text);
  const { node, pos } = profileList(d);
  const schema = d.view.state.schema;
  const item1 = node.child(0);
  const sunk = item1.copy(item1.content.addToEnd(schema.nodes.bullet_list.create(node.attrs, node.child(1))));
  const items = [sunk];
  for (let i = 2; i < node.childCount; i++) items.push(node.child(i));
  d.view.dispatch(d.view.state.tr.replaceWith(pos, pos + node.nodeSize, node.copy(schema.nodes.doc.create(null, items).content)));
  const out = d.save();
  const src = text.split("\n");
  assert.ok(out.includes(src[4] + "\n") && out.includes(src[6] + "\n") && out.includes(src[7] + "\n"), JSON.stringify(out));
  assert.ok(out.includes("**Email**: orin.pell@example.com") && !out.includes("<orin"), JSON.stringify(out));
  await d.destroy();
});

test("an empty paragraph left between two halves of a split list (Enter, Enter) saves as the original list", async () => {
  // Markdown has no empty paragraph: it is dropped (never written as `<br />`), and the
  // halves rejoin into the original list byte for byte (the round-1 "Enter, Enter" shape).
  const text = PROFILE("-");
  const d = await open(text);
  const { node, pos } = profileList(d);
  const first = node.copy(node.content.cut(0, node.child(0).nodeSize));
  const rest = node.copy(node.content.cut(node.child(0).nodeSize));
  const sb = (frag) => { const t = d.serializeBlock(frag); return frag.childCount === 1 && frag.firstChild.type.name === "paragraph" && frag.firstChild.content.size === 0 ? "" : t; };
  d.view.dispatch(d.view.state.tr.replaceWith(pos, pos + node.nodeSize, [first, d.view.state.schema.nodes.paragraph.create(), rest]));
  const out = d.snap && (await import(path.join(outdir, "fidelity.mjs"))).serializeWithSnapshot(d.snap, d.view.state.doc, sb);
  const lines = text.split("\n");
  assert.equal(out, lines.join("\n"));
  assert.equal(d.save(), text);
  await d.destroy();
});

// ---------------------------------------------------------------------------
// Regressions (synthetic text only).

const { hasRaggedTable } = await import(path.join(outdir, "fidelity.mjs"));
const { fixTables } = await import("@milkdown/kit/prose/tables");

const RAGGED = {
  "escaped and code pipes": "| a | b |\n|---|:-:|\n| 1 | 2 |\n| x\\|y | `c|d` |\n",
  "short row": "| a | b | c |\n|---|---|---|\n| 1 | 2 |\n| x | y | z |\n",
  "long row": "| a | b |\n|---|---|\n| 1 | 2 | 3 |\n| x | y |\n",
  "in a list": "- item\n\n  | a | b |\n  |---|---|\n  | 1 |\n",
};

for (const [name, text] of Object.entries(RAGGED)) {
  test(`a ragged table opens read-only (no snapshot): ${name}`, async () => {
    const d = await open(text);
    assert.equal(d.snap, null);
    assert.equal(hasRaggedTable(d.view.state.doc), true);
    await d.destroy();
  });
}

test("instrument: the ragged check agrees with prosemirror-tables' fixTables", async () => {
  const cases = [...Object.values(RAGGED), "| a | b |\n|---|---|\n| 1 | 2 |\n", fs.readFileSync(path.join(fixtures, "tables.md"), "utf8")];
  for (const text of cases) {
    const d = await open(text, { settle: false });
    assert.equal(hasRaggedTable(d.view.state.doc), !!fixTables(d.view.state), JSON.stringify(text));
    await d.destroy();
  }
});

test("an even table with escaped pipes stays mappable and a cell edit undone saves identically", async () => {
  const text = "| a | b |\n|---|:-:|\n| 1 | 2 |\n| x\\|y | `c\\|d` |\n";
  const d = await open(text);
  assert.ok(d.snap);
  editText(d, "a", "1", "1Z");
  assert.deepEqual(changedLines(text, d.save()), [3]);
  editText(d, "a", "1Z", "1");
  assert.equal(d.save(), text);
  await d.destroy();
});

test("an edited table row keeps the other cells' text and padding", async () => {
  const text = "| Item      | Owner        | Done |\n| --------- | ------------ | ---- |\n| Layout    | Juniper Vale | yes  |\n";
  const d = await open(text);
  editText(d, "Item", "Juniper Vale", "Juniper V");
  assert.equal(d.save().split("\n")[2], "| Layout    | Juniper V    | yes  |");
  editText(d, "Item", "Juniper V", "Juniper Vale and Orin Pell");
  assert.equal(d.save().split("\n")[2], "| Layout    | Juniper Vale and Orin Pell | yes  |");
  await d.destroy();
});

test("a one-character edit in a quote with lazy and bare lines changes only that line", async () => {
  const text = "Intro.\n\n> quote line one\nlazy continuation\n> - list in quote\n> - two\n>\n> > nested quote\n\nAfter.\n";
  const d = await open(text);
  let at = null;
  d.view.state.doc.descendants((n, p) => { if (at == null && n.isText && n.text.includes("lazy")) at = p + n.text.indexOf("lazy") + 4; });
  d.view.dispatch(d.view.state.tr.insertText("Z", at));
  const out = d.save();
  assert.deepEqual(changedLines(text, out), [4]);
  assert.equal(out.split("\n")[3], "lazyZ continuation");
  await d.destroy();
});

test("editing a plain quote line keeps every other quote line", async () => {
  const text = "> first line\n> second ~line~ here\n>\n> third & last\n";
  const d = await open(text);
  editText(d, "first", "third & last", "third & lastZ");
  const out = d.save();
  assert.deepEqual(changedLines(text, out), [4]);
  assert.equal(out.split("\n")[3], "> third & lastZ");
  await d.destroy();
});

test("an edited paragraph does not gain \\~ or \\& escapes", async () => {
  const text = "Para about ~47 days of P&L work.\n\nNext.\n";
  const d = await open(text);
  editText(d, "Para", "Para about ~47 days of P&L work.", "Para about ~47 days of P&L workZ.");
  assert.equal(d.save(), "Para about ~47 days of P&L workZ.\n\nNext.\n");
  await d.destroy();
});

test("an empty paragraph between two paragraphs (Enter, Enter) is not written as <br />", async () => {
  const text = "First para.\n\nSecond para.\n";
  const d = await open(text);
  const { node, pos } = findBlock(d.view.state.doc, "First");
  d.view.dispatch(d.view.state.tr.insert(pos + node.nodeSize, d.view.state.schema.nodes.paragraph.create()));
  assert.equal(d.save(), text);
  await d.destroy();
});

test("an original <br /> line is kept when an empty paragraph is added elsewhere", async () => {
  const text = "One.\n\n<br />\n\nTwo.\n\nThree.\n";
  const d = await open(text);
  assert.ok(d.snap);
  const { node, pos } = findBlock(d.view.state.doc, "Three");
  d.view.dispatch(d.view.state.tr.insert(pos + node.nodeSize, d.view.state.schema.nodes.paragraph.create()));
  editText(d, "Two", "Two.", "Two!");
  assert.equal(d.save(), "One.\n\n<br />\n\nTwo!\n\nThree.\n");
  await d.destroy();
});

test("an empty ordered item (Enter at the start of an item) saves as a bare marker, not <br />", async () => {
  const text = "9. nine\n10. ten\n";
  const d = await open(text);
  const { node, pos } = findBlock(d.view.state.doc, "ten");
  const schema = d.view.state.schema;
  const empty = schema.nodes.list_item.create(node.child(1).attrs, schema.nodes.paragraph.create());
  const at = pos + 1 + node.child(0).nodeSize;
  d.view.dispatch(d.view.state.tr.insert(at, empty));
  const out = d.save();
  assert.ok(!out.includes("<br"), JSON.stringify(out));
  assert.match(out, /^9\. nine\n10\.\n11\. ten\n$/);
  await d.destroy();
});
