/* eslint-disable @typescript-eslint/no-require-imports -- Node test contract. */
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const Module = require("node:module");
const { join } = require("node:path");
const test = require("node:test");
const ts = require("typescript");

const read = (file) => readFileSync(join(__dirname, "..", file), "utf8");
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
const { validateTemplateHtml, templateVariables } = load("src/features/operations/document-template-html.ts");
const files = {
  quotation: "penawaran-docgen.html",
  invoice: "invoice-resmi-docgen.html",
  delivery: "surat-jalan-docgen.html",
  handover: "bast-docgen.html",
};
const standard = (kind) => read(`docs/templates/${files[kind]}`);
const allowed = (kind) => new Set(templateVariables(standard(kind)));

for (const kind of Object.keys(files))
  test(`${kind}: the standard template is valid HTML for the editor`, () => {
    assert.deepEqual(validateTemplateHtml(kind, standard(kind), allowed(kind)), []);
  });

test("Editing, deleting and adding content is allowed", () => {
  const html = standard("quotation")
    .replace("We hope to work with you.", "Looking forward to hearing from you.")
    .replace(/<div class="signature">[\s\S]*?<\/div>/, "")
    .replace("</body>", "<p>Extra paragraph with {{nomor_transaksi}}</p></body>");
  assert.deepEqual(validateTemplateHtml("quotation", html, allowed("quotation")), []);
});

test("Unsafe or contract-breaking HTML is refused with a clear reason", () => {
  const html = standard("invoice");
  const problems = (text) => validateTemplateHtml("invoice", text, allowed("invoice")).join(" | ");
  assert.match(problems(html.replace("</body>", "<script>alert(1)</script></body>")), /script/);
  assert.match(problems(html.replace("<header>", '<header onclick="x()">')), /kejadian/);
  assert.match(problems(html.replace("</body>", '<img src="https://evil.example/x.png"></body>')), /alamat luar/);
  assert.match(problems(html.replace("</body>", "<p>{{password}}</p></body>")), /Variabel tidak dikenal.*password/);
  assert.match(problems(html.replace("{{{ringkasan}}}", "")), /Variabel wajib hilang.*ringkasan/);
  assert.match(problems(html.replace(/{{#if isDummy}}[\s\S]*?{{\/if}}/, "")), /isDummy.*dilindungi/);
  assert.match(problems(html.replace("</body>", "{{#each x}}a{{/each}}</body>")), /Hanya/);
  assert.match(problems(html.replace("</body>", "<p>{{nomor_invoice</p></body>")), /belum lengkap/);
  assert.match(problems(""), /kosong/);
});

test("The editor, the version viewer and restore are wired to the stored HTML", () => {
  const editor = read("src/components/document-template-editor.tsx");
  assert.match(editor, /Editor visual/);
  assert.match(editor, /Kode HTML/);
  assert.match(editor, /saveDocumentTemplateHtml/);
  assert.match(editor, /versions\/\$\{version\.id\}\/preview/, "every old version has an eye button");
  const actions = read("src/features/operations/document-settings-actions.ts");
  assert.match(actions, /htmlSource: customHtmlOf\(source\)/, "restoring a hand-written version keeps its HTML");
  const templates = read("src/features/operations/document-templates.ts");
  assert.match(templates, /htmlCustom: Boolean\(input\.htmlSource\)/);
  assert.match(read("src/features/operations/local-qa-renderer.ts"), /customHtmlOf\(active\)/);
  assert.match(read("drizzle/0052_template_html_source.sql"), /html_source/);
});

const visual = load("src/features/operations/document-template-visual.ts");

for (const kind of Object.keys(files))
  test(`${kind}: loading into the visual editor and saving back keeps the template valid`, () => {
    const html = standard(kind);
    const parts = visual.splitTemplate(html);
    assert.match(parts.css, /@page\s*\{/, "the print CSS is kept verbatim");
    // Row variables that live directly inside a table are parked in comments while the browser parses the page.
    const encoded = visual.encodeTableTokens(parts.body);
    assert.doesNotMatch(encoded, /<tbody>\s*{{{/, "no loose variable is left inside a table");
    const saved = visual.buildTemplateDocument(parts, encoded, "#x{color:red}");
    assert.match(saved, /<tbody>\s*{{{baris_barang}}}/, "the row variable is back inside the table body");
    assert.match(saved, /#x\{color:red\}/, "the editor's own CSS is appended");
    assert.deepEqual(validateTemplateHtml(kind, saved, allowed(kind)), []);
  });

test("Minified editor CSS that ends in two closing braces is not mistaken for a broken variable", () => {
  const html = standard("quotation").replace("</style>", "@media (max-width:600px){.a{color:red}}</style>");
  assert.deepEqual(validateTemplateHtml("quotation", html, allowed("quotation")), []);
  assert.match(
    validateTemplateHtml(
      "quotation",
      html.replace("</body>", "<p>{{nomor_penawaran</p></body>"),
      allowed("quotation"),
    ).join(" "),
    /belum lengkap/,
  );
});

test("The code tab is a syntax-highlighting editor that suggests variables after {{", () => {
  const code = read("src/components/document-template-code-editor.tsx");
  assert.match(code, /lang-html/, "HTML, CSS and script colors come from the HTML language");
  assert.match(code, /oneDark/);
  assert.match(code, /autocomplete/, "variables are suggested while typing");
  assert.match(code, /cm-template-variable/, "{{variables}} have their own color");
  const editor = read("src/components/document-template-editor.tsx");
  assert.match(editor, /<DocumentTemplateCodeEditor/);
  assert.doesNotMatch(editor, /<textarea\s+aria-label="HTML template"/, "the plain textarea is gone");
  assert.match(read("src/app/admin/admin-design.css"), /\.gjs-pn-devices-c[\s\S]{0,80}display: none/);
});
