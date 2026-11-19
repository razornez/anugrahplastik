/* eslint-disable @typescript-eslint/no-require-imports -- Node test contract. */
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const Module = require("node:module");
const { join } = require("node:path");
const test = require("node:test");
const ts = require("typescript");
const { JSDOM } = require("jsdom");

// GrapesJS needs a DOM; the headless mode skips its panels and canvas, which is all the round trip needs.
const dom = new JSDOM("<!doctype html><html><body></body></html>", { pretendToBeVisual: true });
for (const key of ["window", "document", "navigator", "DOMParser", "Node", "HTMLElement", "Element", "Text"])
  try {
    global[key] = dom.window[key];
  } catch {
    // Some globals are read-only in newer Node; the others are enough.
  }
const grapesjs = require("grapesjs/dist/grapes.min.js");

function load(relative) {
  const filename = join(__dirname, "..", relative);
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  loaded.paths = module.paths;
  loaded._compile(
    ts.transpileModule(readFileSync(filename, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText,
    filename,
  );
  return loaded.exports;
}
const { splitTemplate, encodeTableTokens, buildTemplateDocument } = load(
  "src/features/operations/document-template-visual.ts",
);
const { validateTemplateHtml, templateVariables } = load("src/features/operations/document-template-html.ts");
const files = {
  quotation: "penawaran-docgen.html",
  invoice: "invoice-resmi-docgen.html",
  delivery: "surat-jalan-docgen.html",
  handover: "bast-docgen.html",
};
const tokens = (html) =>
  [...html.matchAll(/{{[{#/]?\s*[\w. ]+\s*}{0,3}}}/g)].map((match) => match[0].replace(/\s+/g, ""));

for (const [kind, file] of Object.entries(files))
  test(`${kind}: GrapesJS keeps every variable, in order, and the saved page is still valid`, () => {
    const original = readFileSync(join(__dirname, "../docs/templates", file), "utf8");
    const parts = splitTemplate(original);
    const editor = grapesjs.init({
      headless: true,
      storageManager: false,
      components: encodeTableTokens(parts.body),
      style: "",
    });
    const body = editor
      .getHtml()
      .replace(/^\s*<body[^>]*>/i, "")
      .replace(/<\/body>\s*$/i, "");
    const saved = buildTemplateDocument(parts, body, editor.getCss({ avoidProtected: true }) || "");
    assert.deepEqual(tokens(saved), tokens(original), "same variables and conditions, same order");
    assert.match(saved, /@page\s*\{/, "the print CSS survives");
    assert.match(saved, /<tbody>\s*{{{baris_barang}}}/, "row variables stay inside their table");
    assert.deepEqual(validateTemplateHtml(kind, saved, new Set(templateVariables(original))), []);
  });
