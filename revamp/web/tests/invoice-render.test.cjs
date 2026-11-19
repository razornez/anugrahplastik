/* eslint-disable @typescript-eslint/no-require-imports -- Node test fixture loads TypeScript without a build. */
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const Module = require("node:module");
const { join } = require("node:path");
const test = require("node:test");
const ts = require("typescript");

const cache = new Map();
function load(relativePath) {
  const filename = join(__dirname, relativePath);
  if (cache.has(filename)) return cache.get(filename);
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  loaded.paths = module.paths;
  const siblings = { "./invoice-math": "invoice-math.ts", "./quote-math": "quote-math.ts" };
  loaded.require = (id) =>
    id === "./document-labels"
      ? require("./helpers/document-labels.cjs")
      : siblings[id]
        ? load(`../src/features/operations/${siblings[id]}`)
        : require(id);
  loaded._compile(
    ts.transpileModule(readFileSync(filename, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText,
    filename,
  );
  cache.set(filename, loaded.exports);
  return loaded.exports;
}
const { invoiceRenderData, invoiceSummaryRows } = load("../src/features/operations/invoice-render-data.ts");
const { calculateDpInvoice, calculateSettlementInvoice } = load("../src/features/operations/invoice-math.ts");

const finalPreview = {
  kind: "final",
  lines: [
    {
      lineId: "item-1",
      description: "<img src=x onerror=alert(1)>",
      quantity: "40.000",
      unit: "pcs",
      materialName: "HDPE",
      unitPrice: "1000",
      gross: "40000",
      discount: "4000",
      discountKind: "percent",
      discountValue: "10",
    },
  ],
  gross: "40000.00",
  discount: "4000.00",
  goodsSubtotal: "36000.00",
  goodsTax: "3960.00",
  goodsTotal: "39960.00",
  subtotal: "36000.00",
  dpp: "33000.00",
  tax: "3960.00",
  dpApplied: "0.00",
  amountDue: "39960.00",
};
const render = (preview) =>
  invoiceRenderData({
    number: "INV/AMB/001/IX/2026",
    date: new Date("2026-09-29T00:00:00Z"),
    dueAt: new Date("2026-10-29T00:00:00Z"),
    transactionNo: "TRX-UJI",
    title: "Spacer",
    customerName: "PT <script>alert(1)</script>",
    customerAddress: "Alamat",
    customerTaxId: "",
    poNumber: "PO-1",
    terms: "Pembayaran 14 hari",
    issuer: null,
    preview,
  });
const sourceLines = [
  {
    id: "item-1",
    description: "Spacer",
    materialName: "PP",
    quantity: "100",
    unit: "SET",
    unitPrice: "10000",
    taxRate: "12",
    taxMethod: "dpp_11_12",
    discountKind: "percent",
    discountValue: "10",
  },
];

test("HTML baris barang diizinkan tetapi teks pelanggan dan item aman", () => {
  const output = render(finalPreview);
  assert.equal(output.nama_pelanggan, "PT <script>alert(1)</script>"); // Handlebars double braces escape scalar text.
  assert.equal(output.total, output.total_tagihan); // Existing dummy template remains usable.
  assert.match(output.baris_barang, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.doesNotMatch(output.baris_barang, /<img/);
  assert.match(output.baris_barang, /10%/);
  const template = readFileSync(join(__dirname, "../docs/templates/invoice-resmi-docgen.html"), "utf8");
  assert.match(template, /{{{baris_barang}}}/);
  assert.match(template, /{{{logo}}}/);
});

test("Kolom invoice: No, Description, Material, Quantity tanpa ,000, Unit, Price, Total Price, Discount", () => {
  const cells = [...render(finalPreview).baris_barang.matchAll(/<td[^>]*>(.*?)<\/td>/g)].map((match) => match[1]);
  assert.equal(cells.length, 8);
  assert.equal(cells[0], "1");
  assert.equal(cells[2], "HDPE", "material comes right after the description");
  assert.equal(cells[3], "40", "a stored 40.000 prints as 40, not forty thousand");
  assert.equal(cells[4], "pcs");
  assert.match(cells[5], /^Rp\s?1\.000$/, "rupiah without ,00");
  assert.match(cells[7], /^Rp\s?4\.000 \(10%\)$/);
});

test("Ringkasan invoice DP berakhir di Grand Total DP tanpa rincian di bawahnya", () => {
  const dp = calculateDpInvoice(sourceLines, { mode: "percent", value: "50" });
  const labels = invoiceSummaryRows(dp).map(([label]) => label);
  assert.deepEqual(labels, [
    "Total Price (DP 50%)",
    "Discount",
    "Total Price After Discount",
    "DPP Nilai Lain",
    "PPN 12% × DPP Nilai Lain",
    "Grand Total DP",
  ]);
  const output = render(dp);
  assert.equal(output.jenis_tagihan, "DOWN PAYMENT INVOICE");
  assert.match(output.ringkasan, /<tr class="grand"><th>Grand Total DP<\/th><td>Rp\s?499\.500<\/td><\/tr>$/);
});

test("Ringkasan pelunasan menampilkan potongan DP sebelum DPP dan PPN", () => {
  const dp = calculateDpInvoice(sourceLines, { mode: "percent", value: "50" });
  const settlement = calculateSettlementInvoice({
    lines: sourceLines,
    previouslyBilled: [],
    priorDpApplied: "0",
    dpIssued: dp.amountDue,
    dpTax: dp.tax,
    dpDpp: dp.dpp,
    verifiedPayments: dp.amountDue,
  });
  const rows = invoiceSummaryRows(settlement);
  assert.deepEqual(
    rows.map(([label]) => label),
    [
      "Total Price",
      "Discount",
      "Total Price After Discount",
      "Less Down Payment (DP)",
      "DPP Nilai Lain",
      "PPN 12% × DPP Nilai Lain",
      "Grand Total",
    ],
  );
  assert.match(rows[3][1], /^− Rp\s?450\.000$/, "the DP is deducted before tax");
  assert.match(rows.at(-1)[1], /^Rp\s?499\.500$/);
  assert.equal(render(settlement).jenis_tagihan, "SETTLEMENT INVOICE");
});

test("Tanpa diskon, kolom Discount dan dua baris diskon tidak dicetak di invoice", () => {
  const dp = calculateDpInvoice([{ ...sourceLines[0], discountKind: "none", discountValue: "0" }], {
    mode: "percent",
    value: "50",
  });
  assert.deepEqual(
    invoiceSummaryRows(dp).map(([label]) => label),
    ["Total Price (DP 50%)", "DPP Nilai Lain", "PPN 12% × DPP Nilai Lain", "Grand Total DP"],
  );
  const output = render(dp);
  assert.equal(output.kepala_diskon, "");
  assert.doesNotMatch(output.ringkasan, /Discount/);
  assert.equal([...output.baris_barang.matchAll(/<td[^>]*>/g)].length, 7, "seven cells per row, no discount cell");
  const withDiscount = render(finalPreview);
  assert.equal(withDiscount.kepala_diskon, "<th>Discount</th>");
  assert.match(withDiscount.ringkasan, /Discount/);
});
