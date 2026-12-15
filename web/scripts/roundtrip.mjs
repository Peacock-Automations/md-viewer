// Headless round-trip harness (READ-ONLY: never writes the files it checks).
//
//   node web/scripts/roundtrip.mjs [--diff] [--crepe] file.md ...
//
// For each file: split frontmatter, load the body into Milkdown (default:
// commonmark + gfm + trailing + wikilink; with --crepe: the full Crepe editor
// as the app configures it for fidelity, i.e. LaTeX off, no trailing
// paragraph, + wikilink), then report
//   plain    SAME/DIFF  Milkdown's own serializer alone (what we must avoid)
//   mappable yes/no     createSnapshot() != null (no -> read-only banner)
//   patched  SAME/DIFF  no-edit save through serializeWithSnapshot()
// Only file names, flags and line numbers are printed, never file content,
// so the output is safe to paste for private files.
import { JSDOM } from "jsdom";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const web = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outdir = path.join(web, "node_modules/.cache/mdv");
// web/package.json is commonjs, so bundle the TS sources (deps external) first.
await esbuild.build({
  entryPoints: [path.join(web, "src/fidelity.ts"), path.join(web, "src/wikilink.ts")],
  outdir, bundle: true, format: "esm", platform: "node", packages: "external",
  outExtension: { ".js": ".mjs" }, logLevel: "error",
});

const dom = new JSDOM("<!doctype html><div id=app></div>", { pretendToBeVisual: true });
for (const k of ["window", "document", "navigator", "Node", "HTMLElement", "Element", "DOMParser", "MutationObserver", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame", "Text", "DocumentFragment", "Range", "Selection", "KeyboardEvent", "MouseEvent", "Event", "CustomEvent", "ClipboardEvent", "DragEvent", "InputEvent", "FocusEvent", "HTMLInputElement", "HTMLImageElement", "SVGElement", "customElements"]) {
  try { if (dom.window[k]) globalThis[k] = dom.window[k]; } catch {}
}
// Shims Crepe's UI pieces touch while mounting (layout is meaningless in jsdom).
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
globalThis.IntersectionObserver ??= class { observe() {} unobserve() {} disconnect() {} };
window.matchMedia ??= () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
globalThis.matchMedia = window.matchMedia;
dom.window.Range.prototype.getClientRects ??= () => [];
dom.window.Range.prototype.getBoundingClientRect ??= () => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 });
const { splitFrontmatter, createSnapshot, serializeWithSnapshot } = await import(path.join(outdir, "fidelity.mjs"));
const { wikilink } = await import(path.join(outdir, "wikilink.mjs"));
const { Editor, rootCtx, defaultValueCtx, editorViewCtx, serializerCtx } = await import("@milkdown/kit/core");
const { commonmark } = await import("@milkdown/kit/preset/commonmark");
const { gfm } = await import("@milkdown/kit/preset/gfm");
const { trailing, trailingConfig } = await import("@milkdown/kit/plugin/trailing");
const useCrepe = process.argv.includes("--crepe");
const { Crepe } = useCrepe ? await import("@milkdown/crepe") : {};

/** Load `body` into an editor; returns { view, serialize, destroy }. */
async function load(body) {
  const root = document.createElement("div");
  document.body.appendChild(root);
  let editor, destroy;
  if (useCrepe) {
    const crepe = new Crepe({ root, defaultValue: body, features: { [Crepe.Feature.Latex]: false } });
    crepe.editor.config((ctx) => ctx.update(trailingConfig.key, (p) => ({ ...p, shouldAppend: () => false }))).use(wikilink);
    await crepe.create();
    editor = crepe.editor;
    destroy = () => crepe.destroy();
  } else {
    editor = await Editor.make()
      .config((ctx) => { ctx.set(rootCtx, root); ctx.set(defaultValueCtx, body); })
      .use(commonmark).use(gfm).use(trailing).use(wikilink).create();
    destroy = () => editor.destroy();
  }
  const view = editor.action((ctx) => ctx.get(editorViewCtx));
  view.dispatch(view.state.tr); // let appendTransaction plugins settle, as the app would
  const serialize = editor.action((ctx) => ctx.get(serializerCtx));
  return { view, serialize, destroy: async () => { await destroy(); root.remove(); } };
}
const { unified } = await import("unified");
const remarkParse = (await import("remark-parse")).default;
const remarkGfm = (await import("remark-gfm")).default;

/** Top-level mdast types the fidelity layer cannot map (diagnostic only). */
const MAPPABLE = new Set(["paragraph", "heading", "thematicBreak", "blockquote", "code", "html", "list", "table", "footnoteDefinition"]);
const unmappableTypes = (body) => [...new Set(unified().use(remarkParse).use(remarkGfm).parse(body).children.map((c) => c.type).filter((t) => !MAPPABLE.has(t)))];

/** Line numbers (1-based) where a and b first differ; no content. */
function diffLines(a, b) {
  const x = a.split("\n"), y = b.split("\n"), out = [];
  for (let i = 0; i < Math.max(x.length, y.length) && out.length < 5; i++) if (x[i] !== y[i]) out.push(i + 1);
  return out;
}

const showDiff = process.argv.includes("--diff");
const files = process.argv.slice(2).filter((a) => !a.startsWith("--"));
let mappable = 0, patched = 0, plain = 0;
for (const f of files) {
  const text = fs.readFileSync(f, "utf8");
  const { bom, frontmatter, body } = splitFrontmatter(text);
  const { view, serialize, destroy } = await load(body);
  const plainOut = bom + frontmatter + serialize(view.state.doc);
  const snap = createSnapshot(body, view.state.doc);
  const patchedOut = snap ? bom + frontmatter + serializeWithSnapshot(snap, view.state.doc, serialize) : null;
  await destroy();

  if (plainOut === text) plain++;
  if (snap) mappable++;
  if (patchedOut === text) patched++;
  const name = f.split("/").slice(-2).join("/");
  let line = `${name}\n  plain ${plainOut === text ? "SAME" : "DIFF"}  mappable ${snap ? "yes" : "no"}  patched ${patchedOut == null ? "-" : patchedOut === text ? "SAME" : "DIFF"}`;
  if (!snap) {
    const types = unmappableTypes(body);
    line += `  (${types.length ? "unmapped types: " + types.join(",") : "count/gap mismatch"})`;
  }
  if (showDiff && patchedOut != null && patchedOut !== text) line += `  differing lines: ${diffLines(text, patchedOut).join(",")}`;
  console.log(line);
}
console.log(`\n[${useCrepe ? "crepe" : "commonmark+gfm"}] ${files.length} files: mappable ${mappable}, patched identical ${patched}, plain Milkdown identical ${plain}`);
