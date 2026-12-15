// Phase 3 live checks in headless Chrome against the real window.mdv (dev.html).
//
//   node web/scripts/phase3-chrome.mjs OUT_DIR
//
// Needs `node web/build.mjs` first. Serves web/ on 127.0.0.1 (random port),
// loads dev.html (synthetic sample, invented names) and checks that settings,
// column resizing (real mouse drags and double-clicks, edit and read mode) and
// resetColumnWidths never post dirty and never change getText(); that widths
// are posted, restored from load and exported; that short tokens do not wrap;
// that the page never scrolls horizontally at 1100 and 600 px; and that print
// keeps the light palette. Writes web-*.png screenshots into OUT_DIR.
// Exits 1 on the first failed check.

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_CORE || "playwright-core"); // set PLAYWRIGHT_CORE to a playwright-core path if it is not installed here

const web = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = process.argv[2];
if (!out) {
  process.stderr.write("usage: node web/scripts/phase3-chrome.mjs OUT_DIR\n");
  process.exit(2);
}
fs.mkdirSync(out, { recursive: true });

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
const server = http.createServer((req, res) => {
  const rel = decodeURIComponent(new URL(req.url, "http://x").pathname).replace(/^\/+/, "");
  const file = path.resolve(web, rel);
  if (rel === "favicon.ico") {
    res.writeHead(204).end();
    return;
  }
  if (!file.startsWith(web + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${server.address().port}/dev.html`;

let failures = 0;
const check = (ok, label) => {
  process.stdout.write(`${ok ? "ok  " : "FAIL"} ${label}\n`);
  if (!ok) failures++;
};

const browser = await chromium.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 900 }, colorScheme: "light" });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  await page.goto(url);
  await page.waitForFunction(() => window.__mdvMessages.some((m) => m.type === "outline"));
  await page.waitForTimeout(300);

  const sample = await page.evaluate(() => window.__mdvSample);
  const state = () =>
    page.evaluate((sampleText) => ({
      same: window.mdv.getText() === sampleText,
      dirtyTrue: window.__mdvMessages.filter((m) => m.type === "dirty" && m.dirty).length,
      hScroll: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      wide: Array.from(document.querySelectorAll("body *"))
        .filter((e) => !e.closest(".table-wrapper") && e.getBoundingClientRect().right > document.documentElement.clientWidth + 1)
        .slice(0, 5)
        .map((e) => `${e.tagName}.${e.className} show=${e.dataset?.show} role=${e.dataset?.role} r=${Math.round(e.getBoundingClientRect().left)}-${Math.round(e.getBoundingClientRect().right)}`),
    }), sample);
  const clean = async (label) => {
    const s = await state();
    check(s.same && s.dirtyTrue === 0, `${label}: getText() unchanged, never dirty`);
    check(s.hScroll <= 0, `${label}: no horizontal page scroll (${s.hScroll}${s.hScroll > 0 ? ` ${s.wide.join(", ")}` : ""})`);
  };

  await clean("load");
  check(
    await page.evaluate(() => !document.body.textContent.includes("Open in VS Code") && document.querySelector(".mdv-toolbar").hidden),
    "no in-page Open in VS Code button; empty mode row collapsed",
  );

  // Lowest text contrast per role: computed colour against the effective
  // (composited) background. Code-block syntax spans, links, wikilinks, header
  // cells, muted text (properties count, list markers, quotes).
  const contrast = () =>
    page.evaluate(() => {
      const canvas = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
      const rgba = (css) => {
        canvas.clearRect(0, 0, 1, 1);
        canvas.fillStyle = "#000";
        canvas.fillStyle = css;
        canvas.fillRect(0, 0, 1, 1);
        const [r, g, b, a] = canvas.getImageData(0, 0, 1, 1).data;
        return [r, g, b, a / 255];
      };
      const over = (top, under) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])).concat(1);
      const bgOf = (el) => {
        const layers = [];
        for (let n = el; n; n = n.parentElement) {
          const c = rgba(getComputedStyle(n).backgroundColor);
          if (c[3] > 0) layers.push(c);
          if (c[3] >= 1) break;
        }
        let bg = [255, 255, 255, 1];
        if (layers.length && layers[layers.length - 1][3] >= 1) bg = layers.pop();
        while (layers.length) bg = over(layers.pop(), bg);
        return bg;
      };
      const lum = ([r, g, b]) => [r, g, b].map((v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }).reduce((s, c, i) => s + c * [0.2126, 0.7152, 0.0722][i], 0);
      const ratio = (el) => {
        const bg = bgOf(el);
        const fg = over(rgba(getComputedStyle(el).color), bg);
        const [a, b] = [lum(fg), lum(bg)].sort((x, y) => y - x);
        return (a + 0.05) / (b + 0.05);
      };
      const roles = {
        body: ".ProseMirror > p",
        heading: ".ProseMirror h2",
        link: ".ProseMirror a[href]",
        wikilink: ".ProseMirror .mdv-wikilink",
        inlineCode: ".ProseMirror p code",
        syntax: ".milkdown-code-block .cm-line span",
        header: ".milkdown-table-block th",
        quote: ".ProseMirror blockquote p",
        muted: ".mdv-props-count",
        listLabel: ".milkdown-list-item-block .label-wrapper",
      };
      const out = {};
      for (const [role, sel] of Object.entries(roles)) {
        const els = Array.from(document.querySelectorAll(sel)).filter((e) => e.textContent.trim());
        if (els.length) out[role] = Math.min(...els.map(ratio)).toFixed(2);
      }
      return out;
    });

  // ---------------------------------------------------------------- presets
  const presets = await page.evaluate(() => Object.keys(window.__mdvPresets));
  for (const name of presets) {
    await page.evaluate((n) => window.mdv.applySettings(window.__mdvPresets[n]), name);
    await page.waitForTimeout(150);
    const colours = await page.evaluate((n) => {
      const preset = window.__mdvPresets[n];
      const palette = preset.appearance === "dark" ? preset.theme.dark : preset.theme.light;
      const probe = document.createElement("div");
      probe.style.color = palette.background;
      document.body.append(probe);
      const want = getComputedStyle(probe).color;
      probe.remove();
      return { want, got: getComputedStyle(document.body).backgroundColor };
    }, name);
    check(colours.want === colours.got, `${name}: page background ${colours.got}`);
    const ratios = await contrast();
    const low = Object.entries(ratios).filter(([, r]) => Number(r) < 4.5);
    check(low.length === 0, `${name}: text contrast >= 4.5 (${JSON.stringify(ratios)})`);
    await clean(name);
    if (!["high-contrast-dark", "night-in-light-slot"].includes(name)) {
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({ path: path.join(out, `web-${name}.png`) });
    }
  }

  // System appearance follows prefers-color-scheme.
  await page.evaluate(() => window.mdv.applySettings({ ...window.__mdvPresets.light, appearance: "system" }));
  await page.emulateMedia({ colorScheme: "dark" });
  check((await page.evaluate(() => getComputedStyle(document.body).backgroundColor)) === "rgb(30, 30, 30)", "system + OS dark: dark palette");
  await page.emulateMedia({ colorScheme: "light" });
  check((await page.evaluate(() => getComputedStyle(document.body).backgroundColor)) === "rgb(255, 255, 255)", "system + OS light: light palette");

  // Print keeps the light defaults even under Night.
  await page.evaluate(() => window.mdv.applySettings(window.__mdvPresets.night));
  await page.emulateMedia({ media: "print" });
  check((await page.evaluate(() => getComputedStyle(document.body).backgroundColor)) === "rgb(255, 255, 255)", "print under Night: light background");
  await page.emulateMedia({ media: "screen" });

  // ---------------------------------------------------------------- editor flags
  await page.evaluate(() => window.mdv.applySettings({ ...window.__mdvPresets.light, editor: { spellcheck: false, typewriter: true, focusMode: true } }));
  await page.waitForTimeout(100);
  check((await page.evaluate(() => document.querySelector(".ProseMirror").getAttribute("spellcheck"))) === "false", "spellcheck off -> attribute false");
  const para = page.locator(".ProseMirror > p").first();
  await para.click();
  await page.waitForTimeout(150);
  const focus = await page.evaluate(() => {
    const current = document.querySelectorAll(".ProseMirror > .mdv-focus-current");
    const other = document.querySelector(".ProseMirror > h2");
    return { count: current.length, dim: other ? getComputedStyle(other).opacity : null, typewriter: document.body.classList.contains("mdv-typewriter") };
  });
  check(focus.count === 1 && focus.dim === "0.4" && focus.typewriter, `focus mode dims other blocks (${JSON.stringify(focus)})`);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: path.join(out, "web-focus-mode.png") });
  await clean("focus mode + typewriter + caret placed");
  await page.evaluate(() => window.mdv.setReadOnly(true));
  check(!(await page.evaluate(() => document.body.classList.contains("mdv-focus-mode"))), "focus mode off in read mode");
  await page.evaluate(() => window.mdv.setReadOnly(false));
  await page.evaluate(() => window.mdv.applySettings({ ...window.__mdvPresets.light, editor: { spellcheck: true, typewriter: false, focusMode: false } }));
  check((await page.evaluate(() => document.querySelector(".ProseMirror").getAttribute("spellcheck"))) === "true", "spellcheck on -> attribute true");
  await clean("flags back off");

  // ---------------------------------------------------------------- short tokens
  const wrap = await page.evaluate(() => {
    const cell = Array.from(document.querySelectorAll(".milkdown-table-block td")).find((c) => c.textContent === "2027-01-12");
    const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    range.selectNodeContents(walker.nextNode());
    const lines = new Set(Array.from(range.getClientRects(), (r) => Math.round(r.top))).size;
    return { nowrap: cell.classList.contains("mdv-nowrap"), lines };
  });
  check(wrap.nowrap && wrap.lines === 1, `date cell stays on one line (${JSON.stringify(wrap)})`);

  // ---------------------------------------------------------------- column resize
  const messages = () => page.evaluate(() => window.__mdvMessages.filter((m) => m.type === "columnWidths"));
  const grip = async (tableIndex, column) => {
    const block = page.locator(".milkdown-table-block").nth(tableIndex);
    await block.scrollIntoViewIfNeeded();
    const head = block.locator("tbody > tr").first().locator("th").nth(column);
    await head.hover();
    await page.waitForTimeout(80);
    const box = await page.evaluate(({ t, c }) => {
      const g = document.querySelectorAll(".milkdown-table-block")[t].querySelectorAll(".mdv-col-grip")[c];
      const r = g.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, cursor: getComputedStyle(g).cursor, w: r.width, h: r.height };
    }, { t: tableIndex, c: column });
    return box;
  };
  const drag = async (tableIndex, column, dx) => {
    const g = await grip(tableIndex, column);
    await page.mouse.move(g.x, g.y);
    await page.mouse.down();
    for (let i = 1; i <= 5; i++) await page.mouse.move(g.x + (dx * i) / 5, g.y);
    await page.mouse.up();
    await page.waitForTimeout(120);
    return g;
  };
  const widthsOf = (tableIndex) =>
    page.evaluate((t) => Array.from(document.querySelectorAll(".milkdown-table-block")[t].querySelectorAll("tbody > tr:first-child > th"), (c) => Math.round(c.getBoundingClientRect().width)), tableIndex);

  const g0 = await grip(1, 0);
  check(g0.cursor === "col-resize" && g0.h > 10, `grip on header border: cursor ${g0.cursor}, ${g0.w}x${g0.h}`);
  const before = await widthsOf(1);
  await drag(1, 0, 90);
  const after = await widthsOf(1);
  let posted = await messages();
  check(posted.length === 1 && posted[0].tableKey === "table-1-5" && posted[0].widths.length === 5, `edit-mode drag posts columnWidths (${JSON.stringify(posted.at(-1))})`);
  check(Math.abs(after[0] - before[0] - 90) <= 3 && Math.abs(after[1] - before[1]) <= 2, `column 0 grew by ~90 (${before[0]} -> ${after[0]}), column 1 kept (${before[1]} -> ${after[1]})`);
  await clean("edit-mode drag");

  // A date column cannot be dragged narrower than its dates.
  await drag(1, 1, -400);
  const narrow = await page.evaluate(() => {
    const cell = Array.from(document.querySelectorAll(".milkdown-table-block td")).find((c) => c.textContent === "2027-01-12");
    return cell.scrollWidth <= cell.clientWidth + 1;
  });
  check(narrow, "drag clamps at the date width (no clipping)");

  // Double-click fits the Notes column to its content (capped at the view).
  const n0 = (await messages()).length;
  await page.evaluate(() => {
    const w = document.querySelectorAll(".milkdown-table-block")[1].querySelector(".table-wrapper");
    w.scrollLeft = w.scrollWidth;
  });
  const gNotes = await grip(1, 4);
  await page.mouse.dblclick(gNotes.x, gNotes.y);
  await page.waitForTimeout(150);
  posted = await messages();
  check(posted.length > n0, `double-click posts (${posted.length - n0} message(s))`);
  await clean("double-click auto-fit");
  check(await page.evaluate(() => {
    const w = document.querySelectorAll(".milkdown-table-block")[1].querySelector(".table-wrapper");
    return w.scrollWidth > w.clientWidth;
  }), "wide table scrolls inside its own wrapper");

  // Read mode.
  await page.evaluate(() => window.mdv.setReadOnly(true));
  const r0 = (await messages()).length;
  await drag(0, 1, 60);
  check((await messages()).length === r0 + 1, "read-mode drag posts columnWidths");
  await clean("read-mode drag");
  await page.evaluate(() => window.mdv.setReadOnly(false));

  // Export uses the current widths.
  const html = await page.evaluate(() => window.mdv.exportHTML());
  check(/<colgroup class="mdv-cols">/.test(html) && /<table class="mdv-sized" style="width: \d+px;">/.test(html) && !/<script/i.test(html), "exportHTML carries the widths, no script");

  // Screenshots of the resized tables at 1100 and 600, pointer on a grip.
  const showTables = async (name) => {
    await page.evaluate(() => {
      for (const w of document.querySelectorAll(".table-wrapper")) w.scrollLeft = 0;
    });
    const g = await grip(1, 1);
    await page.evaluate(() => window.scrollBy(0, -260));
    await page.waitForTimeout(80);
    const again = await page.evaluate(() => {
      const r = document.querySelectorAll(".milkdown-table-block")[1].querySelectorAll(".mdv-col-grip")[1].getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    await page.mouse.move(again.x, again.y);
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(out, name) });
    return g;
  };
  await page.evaluate(() => window.mdv.applySettings(window.__mdvPresets.light));
  await showTables("web-table-1100.png");
  await page.setViewportSize({ width: 600, height: 900 });
  await page.waitForTimeout(200);
  await showTables("web-table-600.png");
  await clean("600 wide, resized tables");
  await page.evaluate(() => window.mdv.applySettings(window.__mdvPresets.night));
  await page.waitForTimeout(100);
  await page.screenshot({ path: path.join(out, "web-table-600-night.png") });
  await clean("600 wide, Night");
  await page.setViewportSize({ width: 1100, height: 900 });

  // Print: sized tables fit the page width.
  await page.emulateMedia({ media: "print" });
  const printFit = await page.evaluate(() => {
    const t = document.querySelectorAll(".milkdown-table-block")[1].querySelector("table");
    return t.getBoundingClientRect().width <= document.querySelector(".mdv-page").getBoundingClientRect().width + 1;
  });
  check(printFit, "print: resized table fits the page width");
  await page.emulateMedia({ media: "screen" });

  // Reset, then restore from load.
  await page.evaluate(() => window.mdv.resetColumnWidths());
  check((await page.evaluate(() => document.querySelectorAll("colgroup.mdv-cols").length)) === 0, "resetColumnWidths removes all sizing");
  await clean("reset");
  const last = (await messages()).filter((m) => m.tableKey === "table-1-5").at(-1);
  await page.evaluate((w) => window.mdv.load({ text: window.__mdvSample, path: "/Users/demo/Notes/Harbor Lantern.md", readOnly: false, columnWidths: { "table-1-5": w } }), last.widths);
  await page.waitForFunction(() => document.querySelectorAll("colgroup.mdv-cols").length === 1);
  await page.waitForTimeout(200);
  const restored = await widthsOf(1);
  check(restored.every((w, i) => Math.abs(w - last.widths[i]) <= 2), `widths restored from load (${restored} vs ${last.widths})`);
  check(await page.evaluate((s) => window.mdv.getText() === s, sample), "getText() after reload with widths");

  // A larger text size after a resize never clips a date or number: the
  // display widths grow to the tokens, the stored widths stay as dragged
  // (nothing posted) and the document stays clean.
  const clippedCells = () =>
    page.evaluate(() =>
      Array.from(document.querySelectorAll(".milkdown-table-block .mdv-nowrap"))
        .filter((c) => c.scrollWidth > c.clientWidth + 1)
        .map((c) => `${c.textContent} ${c.scrollWidth}>${c.clientWidth}`),
    );
  const big0 = (await messages()).length;
  for (const sizePt of [20, 24]) {
    await page.evaluate((pt) => window.mdv.applySettings({ ...window.__mdvPresets.light, typography: { ...window.__mdvPresets.light.typography, sizePt: pt } }), sizePt);
    await page.waitForTimeout(200);
    const cut = await clippedCells();
    check(cut.length === 0, `size ${sizePt} after a resize: no clipped date/number cells (${cut.join(", ")})`);
  }
  check((await messages()).length === big0, "text size change posts no columnWidths");
  check(/<colgroup class="mdv-cols">/.test(await page.evaluate(() => window.mdv.exportHTML())), "sized table still sized at 24");
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.locator(".milkdown-table-block").nth(1).scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(out, "web-table-size24.png") });
  await clean("text size 24 with stored widths");
  await page.evaluate(() => window.mdv.applySettings(window.__mdvPresets.light));
  await page.waitForTimeout(150);
  const back = await widthsOf(1);
  check(back.every((w, i) => Math.abs(w - last.widths[i]) <= 2), `back at the default size the stored widths return (${back} vs ${last.widths})`);

  // An edit inside a sized table (a real edit, so dirty is expected here):
  // the colgroup survives the node view update and nothing of it is saved.
  // Click a paragraph first: in headless Chrome the very first click on a
  // cell after mdv.load sometimes selects the whole cell text (3 of 12 runs,
  // also on the round-2 build and without widths; not seen in WKWebView), and
  // typing would then replace it. Then assert a collapsed caret before typing.
  await page.locator(".ProseMirror > p").first().click();
  await page.waitForTimeout(100);
  const cell = page.locator(".milkdown-table-block").nth(1).locator("td", { hasText: "Ship it" });
  await cell.click();
  await page.waitForTimeout(100);
  await page.keyboard.press("End");
  const caret = await page.evaluate(() => ({ collapsed: window.getSelection().isCollapsed, cells: document.querySelectorAll(".selectedCell").length }));
  check(caret.collapsed && caret.cells === 0, `caret collapsed in the cell before typing (${JSON.stringify(caret)})`);
  await page.keyboard.type("Z");
  await page.waitForTimeout(200);
  const edited = await page.evaluate(() => ({
    text: window.mdv.getText(),
    cols: document.querySelectorAll(".milkdown-table-block")[1].querySelectorAll("colgroup.mdv-cols > col").length,
  }));
  check(edited.text.includes("Ship itZ") && edited.cols === 5, `edit in a sized table: colgroup kept, edit saved (cols=${edited.cols}, typed=${edited.text.includes("Ship itZ")}, around Z: ${JSON.stringify(edited.text.slice(Math.max(0, edited.text.indexOf("Z") - 60), edited.text.indexOf("Z") + 20))})`);
  check(!/colgroup|colwidth|width:|<col/i.test(edited.text), "saved text carries no widths");
  // That edit was meant to dirty the document; start counting afresh.
  await page.evaluate(() => (window.__mdvMessages.length = 0));

  // Focus mode with a sized table: caret into the table and out again keeps the widths.
  await page.evaluate(() => window.mdv.load({ text: window.__mdvSample, path: "/Users/demo/Notes/Harbor Lantern.md", readOnly: false, columnWidths: { "table-1-5": [186, 118, 112, 96, 345] } }));
  await page.waitForFunction(() => document.querySelectorAll("colgroup.mdv-cols").length === 1);
  await page.evaluate(() => window.mdv.applySettings({ ...window.__mdvPresets.light, editor: { spellcheck: true, typewriter: false, focusMode: true } }));
  await page.locator(".milkdown-table-block").nth(1).locator("td", { hasText: "Prototype" }).click();
  await page.waitForTimeout(150);
  const inTable = await page.evaluate(() => ({ cols: document.querySelectorAll("colgroup.mdv-cols").length, lit: !!document.querySelectorAll(".milkdown-table-block")[1].closest(".mdv-focus-current") }));
  await page.locator(".ProseMirror > p").first().click();
  await page.waitForTimeout(150);
  const outTable = await page.evaluate(() => document.querySelectorAll("colgroup.mdv-cols").length);
  const kept = await widthsOf(1);
  check(inTable.cols === 1 && inTable.lit && outTable === 1 && Math.abs(kept[4] - 345) <= 2, `focus mode in and out of a sized table keeps widths (${JSON.stringify(inTable)}, ${outTable}, ${kept})`);
  await clean("focus mode + sized table");

  // Typewriter: typing at the end of a long document keeps the caret line near the centre.
  await page.evaluate(() => {
    const long = window.__mdvSample + Array.from({ length: 60 }, (_, i) => `\nParagraph ${i + 1} of filler text for scrolling.\n`).join("");
    window.mdv.load({ text: long, path: "/Users/demo/Notes/Long.md", readOnly: false });
  });
  await page.waitForFunction(() => document.body.textContent.includes("Paragraph 60 of"));
  await page.evaluate(() => window.mdv.applySettings({ ...window.__mdvPresets.light, editor: { spellcheck: true, typewriter: true, focusMode: false } }));
  await page.evaluate(() => window.scrollTo(0, 0));
  // (No End key: on macOS it scrolls the page, animated, instead of moving the caret.)
  await page.locator(".ProseMirror > p", { hasText: "Paragraph 40 of" }).click();
  await page.keyboard.type(" more");
  await page.keyboard.press("Enter");
  await page.keyboard.type("typed line");
  await page.waitForTimeout(250);
  const centred = await page.evaluate(() => {
    const sel = window.getSelection();
    const r = sel.getRangeAt(0).getBoundingClientRect();
    const topBar = document.querySelector(".mdv-top").offsetHeight;
    return { caret: Math.round((r.top + r.bottom) / 2), centre: Math.round(topBar + (window.innerHeight - topBar) / 2) };
  });
  check(Math.abs(centred.caret - centred.centre) <= 24, `typewriter keeps the caret centred (${JSON.stringify(centred)})`);

  // 600 wide: hovering a column that is only partly visible never widens the page.
  await page.evaluate(() => window.mdv.load({ text: window.__mdvSample, path: "/Users/demo/Notes/Harbor Lantern.md", readOnly: false, columnWidths: { "table-1-5": [186, 118, 112, 96, 345] } }));
  await page.waitForFunction(() => document.querySelectorAll("colgroup.mdv-cols").length === 1);
  await page.setViewportSize({ width: 600, height: 900 });
  await page.locator(".milkdown-table-block").nth(1).scrollIntoViewIfNeeded();
  const notes = await page.locator(".milkdown-table-block").nth(1).locator("th").nth(4).boundingBox();
  await page.mouse.move(Math.min(notes.x + 20, 565), notes.y + notes.height / 2);
  await page.mouse.move(Math.min(notes.x + 24, 566), notes.y + notes.height / 2 + 2);
  await page.waitForTimeout(250);
  check((await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)) <= 0, "600: hovering a half-visible column keeps the page from scrolling");

  // Print: a sized table at page width never clips its short tokens.
  await page.emulateMedia({ media: "print" });
  const clipped = await page.evaluate(() => Array.from(document.querySelectorAll(".mdv-nowrap")).filter((c) => c.scrollWidth > c.clientWidth + 1).length);
  check(clipped === 0, `print: no clipped date/number cells (${clipped})`);
  await page.emulateMedia({ media: "screen" });
  await page.setViewportSize({ width: 1100, height: 900 });

  check(errors.length === 0, `no page errors (${errors.join(" | ")})`);
} finally {
  await browser.close();
  server.close();
}
process.stdout.write(failures ? `${failures} check(s) failed\n` : "all checks passed\n");
process.exit(failures ? 1 : 0);
