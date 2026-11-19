/* eslint-disable @typescript-eslint/no-require-imports -- Contracts for the November 2026 document revision. */
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const Module = require("node:module");
const { join } = require("node:path");
const test = require("node:test");
const ts = require("typescript");

// The editable-label markers are comments; the assertions below read the visible markup only.
const template = (file) =>
  readFileSync(join(__dirname, "../docs/templates", file), "utf8").replace(/<!--\/?L(?::\w+)?-->/g, "");
const files = {
  quotation: "penawaran-docgen.html",
  invoice: "invoice-resmi-docgen.html",
  delivery: "surat-jalan-docgen.html",
  handover: "bast-docgen.html",
};
const headings = (html) =>
  [...html.slice(html.indexOf("<thead>"), html.indexOf("</thead>")).matchAll(/<th>([^<]+)<\/th>/g)].map(
    (match) => match[1],
  );

test("Every PDF uses A4 with 2.4 cm margins on all sides and an English page counter", () => {
  for (const file of Object.values(files)) {
    const html = template(file);
    assert.match(html, /@page \{\s*size: A4;\s*margin: 24mm;/, `${file} must use 24 mm margins`);
    assert.match(html, /content: "Page " counter\(page\)/, `${file} numbers pages in English`);
    assert.match(html, /footer \{[^}]*font-size: 10px;/, `${file} has the larger footer`);
  }
  const compiler = readFileSync(join(__dirname, "../src/features/operations/document-templates.ts"), "utf8");
  assert.match(compiler, /@media screen\{body\{padding:24mm!important\}\}/, "the on-screen preview matches the PDF");
});

test("Column headings are in English, in the order the owner asked for", () => {
  assert.deepEqual(headings(template(files.invoice)), [
    "No",
    "Description",
    "Material",
    "Quantity",
    "Unit",
    "Price",
    "Total Price",
  ]);
  assert.deepEqual(headings(template(files.quotation)), [
    "No",
    "Product / Work",
    "Moulding",
    "Material",
    "Quantity",
    "Unit Price",
    "Total Price",
  ]);
  for (const file of [files.invoice, files.quotation])
    assert.match(
      template(file),
      /<th>Total Price<\/th>\s*\{\{\{kepala_diskon\}\}\}/,
      "Discount heading is data-driven",
    );
  assert.deepEqual(headings(template(files.delivery)), ["No", "Description", "Material", "Qty", "Unit", "Remark"]);
  assert.match(template(files.delivery), /<th>Unit<\/th>\s*\{\{\{kepala_kemasan\}\}\}\s*<th>Remark<\/th>/);
  assert.deepEqual(headings(template(files.handover)), [
    "No",
    "Description",
    "Sacks",
    "Plastic Packs",
    "Delivered",
    "Received",
    "Net (kg)",
    "Remark",
  ]);
});

test("The quotation shows DPP Nilai Lain and keeps the main title and data contract", () => {
  const html = template(files.quotation);
  assert.match(html, /<td>DPP Nilai Lain<\/td>/);
  assert.doesNotMatch(html, /<td>DPP<\/td>/);
  assert.match(html, /<span class="single-line">\{\{\{syarat_bayar\}\}\}<\/span\s*>/);
  assert.match(html, /QUOTATION/);
});

test("The invoice summary ends at the grand total, with no breakdown underneath", () => {
  const html = template(files.invoice);
  assert.match(html, /<table class="summary"[^>]*>\s*<tbody>\s*\{\{\{ringkasan\}\}\}/);
  for (const retired of ["Total sebelum penerapan DP", "DP yang diterapkan", "Rincian pajak tagihan ini"])
    assert.doesNotMatch(html, new RegExp(retired), `${retired} must be gone`);
  const summaryEnd = html.indexOf("</table>", html.indexOf('class="summary"'));
  assert.ok(html.indexOf('class="footer-grid"') > summaryEnd, "payment terms follow the summary table");
});

test("The surat jalan drops the planned schedule and Delivery Order, and lays out the header as requested", () => {
  const html = template(files.delivery);
  assert.doesNotMatch(html, /Rencana pengiriman/i);
  assert.doesNotMatch(html, /Delivery Order/);
  assert.doesNotMatch(html, /\{\{nomor_do\}\}/);
  const left = html.slice(html.indexOf("delivery-head__to"), html.indexOf("delivery-head__facts"));
  const right = html.slice(html.indexOf("delivery-head__facts"), html.indexOf("</section>"));
  for (const label of ["Customer", "Receiver PIC", "Delivery Address"]) assert.match(left, new RegExp(label));
  for (const label of ["Delivery Date", "PO Number"]) assert.match(right, new RegExp(label));
  assert.doesNotMatch(html, /Jatuh tempo|Due Date/i, "the surat jalan has no due date");
  assert.match(html, /class="address-lines">\{\{alamat\}\}/);
});

test("The quotation payment term prints as one tidy row", () => {
  const filename = join(__dirname, "../src/features/operations/quotation-letter.ts");
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  loaded.paths = module.paths;
  loaded.require = (id) =>
    id === "./quote-math"
      ? loadQuoteMath()
      : id === "./document-labels"
        ? require("./helpers/document-labels.cjs")
        : require(id);
  function loadQuoteMath() {
    const mathFile = join(__dirname, "../src/features/operations/quote-math.ts");
    const math = new Module(mathFile, module);
    math.filename = mathFile;
    math.paths = module.paths;
    math._compile(
      ts.transpileModule(readFileSync(mathFile, "utf8"), {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
      }).outputText,
      mathFile,
    );
    return math.exports;
  }
  loaded._compile(
    ts.transpileModule(readFileSync(filename, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText,
    filename,
  );
  const { defaultQuotationLetter, quotationRenderData } = loaded.exports;
  const letter = { ...defaultQuotationLetter("Spacer", "Bandung"), paymentTerms: "DP 50%;\nPelunasan 50% <segera>." };
  const data = quotationRenderData({
    number: "Q-1",
    version: 1,
    issuedAt: new Date("2026-11-10T02:00:00Z"),
    transactionNo: "TRX-1",
    customerName: "PT Contoh",
    letter,
    lines: [
      {
        description: "Spacer",
        quantity: "10",
        unit: "pcs",
        unitPrice: "1000",
        taxRate: "12",
        taxMethod: "dpp_11_12",
        discountKind: "none",
        discountValue: "0",
      },
    ],
    attachments: [],
    issuer: {
      legalName: "CV Contoh",
      address: "Bandung",
      phone: "0",
      email: "uji@example.invalid",
      website: "",
      signerName: "A",
      signerTitle: "B",
      logoDataUri: "",
    },
  });
  assert.equal(data.syarat_bayar, "DP 50%; Pelunasan 50% &lt;segera&gt;");
  assert.doesNotMatch(data.syarat_bayar, /<br/);
});
