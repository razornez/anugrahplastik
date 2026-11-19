/* eslint-disable @typescript-eslint/no-require-imports -- Node test fixture loads TypeScript without a build. */
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const Module = require("node:module");
const { join } = require("node:path");
const test = require("node:test");
const ts = require("typescript");

function load(relativePath) {
  const filename = join(__dirname, relativePath);
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  loaded.paths = module.paths;
  loaded.require = (id) => (id === "./quote-math" ? load("../src/features/operations/quote-math.ts") : require(id));
  const source = readFileSync(filename, "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  loaded._compile(compiled, filename);
  return loaded.exports;
}

const { calculateDpInvoice, calculateDeliveryInvoice, calculateSettlementInvoice, formatInvoiceNumber } = load(
  "../src/features/operations/invoice-math.ts",
);
const lines = [
  {
    id: "item-1",
    description: "Spacer",
    materialName: "HDPE",
    quantity: "100",
    unit: "pcs",
    unitPrice: "10000",
    taxRate: "12",
    taxMethod: "dpp_11_12",
    discountKind: "percent",
    discountValue: "10",
  },
];

test("nomor invoice memakai counter dan bulan Romawi", () => {
  assert.equal(formatInvoiceNumber(42, 2026, 9), "INV/AMB/042/IX/2026");
  assert.throws(() => formatInvoiceNumber(0, 2026, 9));
});

test("DP, dua pengiriman, dan kredit DP tidak menagih order dua kali", () => {
  const dp = calculateDpInvoice(lines, { mode: "percent", value: "50" });
  const first = calculateDeliveryInvoice({
    lines,
    shipment: [{ lineId: "item-1", quantity: "40" }],
    previouslyBilled: [],
    dpApplied: "249750",
    priorDpApplied: "0",
    dpIssued: "499500",
    dpTax: dp.tax,
    dpDpp: dp.dpp,
    verifiedPayments: "499500",
  });
  const second = calculateDeliveryInvoice({
    lines,
    shipment: [{ lineId: "item-1", quantity: "60" }],
    previouslyBilled: [{ lineId: "item-1", quantity: "40" }],
    dpApplied: "249750",
    priorDpApplied: "249750",
    dpIssued: "499500",
    dpTax: dp.tax,
    dpDpp: dp.dpp,
    verifiedPayments: "499500",
  });
  assert.equal(first.discount, "40000.00");
  assert.equal(second.discount, "60000.00");
  assert.equal(Number(first.goodsSubtotal) + Number(first.goodsTax), Number(first.goodsTotal));
  assert.equal(Number(first.goodsTotal) - Number(first.dpApplied), Number(first.amountDue));
  assert.equal(Number(second.goodsTotal) - Number(second.dpApplied), Number(second.amountDue));
  assert.equal(Number(dp.amountDue) + Number(first.amountDue) + Number(second.amountDue), 999000);
  assert.equal(Number(dp.tax) + Number(first.tax) + Number(second.tax), 99000);
  assert.throws(() =>
    calculateDeliveryInvoice({
      lines,
      shipment: [{ lineId: "item-1", quantity: "61" }],
      previouslyBilled: [{ lineId: "item-1", quantity: "40" }],
      dpApplied: "0",
      priorDpApplied: "0",
      dpIssued: "0",
      dpTax: "0",
      dpDpp: "0",
      verifiedPayments: "0",
    }),
  );
});

test("DP tidak boleh melebihi pembayaran yang sudah diverifikasi", () => {
  const dp = calculateDpInvoice(lines, { mode: "amount", value: "300000" });
  assert.throws(() =>
    calculateDeliveryInvoice({
      lines,
      shipment: [{ lineId: "item-1", quantity: "40" }],
      previouslyBilled: [],
      dpApplied: "150000",
      priorDpApplied: "0",
      dpIssued: dp.amountDue,
      dpTax: dp.tax,
      dpDpp: dp.dpp,
      verifiedPayments: "0",
    }),
  );
});

test("DP 50% adalah persentase nilai setelah diskon; PPN dari DPP Nilai Lain ditambahkan di atasnya", () => {
  const dp = calculateDpInvoice(lines, { mode: "percent", value: "50" });
  // Order: 1.000.000 gross, 10% discount → 900.000; DPP Nilai Lain 11/12 → 825.000; PPN 12% → 99.000.
  assert.equal(dp.gross, "500000.00");
  assert.equal(dp.discount, "50000.00");
  assert.equal(dp.goodsSubtotal, "450000.00", "Total Price After Discount");
  assert.equal(dp.dpp, "412500.00", "DPP Nilai Lain = 11/12 × DP");
  assert.equal(dp.tax, "49500.00", "PPN 12% × DPP Nilai Lain");
  assert.equal(dp.amountDue, "499500.00", "Grand Total DP = DP after discount + PPN");
  assert.equal(dp.dpPercent, "50.00");
  const byAmount = calculateDpInvoice(lines, { mode: "amount", value: "450000" });
  assert.equal(byAmount.amountDue, dp.amountDue, "the same DP typed in rupiah gives the same invoice");
  assert.equal(byAmount.dpPercent, null);
});

test("DP di luar batas ditolak", () => {
  assert.throws(() => calculateDpInvoice(lines, { mode: "percent", value: "0" }), /0%/);
  assert.throws(() => calculateDpInvoice(lines, { mode: "percent", value: "100.01" }), /100%/);
  assert.throws(() => calculateDpInvoice(lines, { mode: "amount", value: "900000.01" }), /melebihi/);
  assert.equal(calculateDpInvoice(lines, { mode: "percent", value: "100" }).amountDue, "999000.00");
});

const settlementCredit = (overrides = {}) => {
  const dp = calculateDpInvoice(lines, { mode: "percent", value: "50" });
  return {
    lines,
    previouslyBilled: [],
    priorDpApplied: "0",
    dpIssued: dp.amountDue,
    dpTax: dp.tax,
    dpDpp: dp.dpp,
    verifiedPayments: dp.amountDue,
    ...overrides,
  };
};

test("Pelunasan menagih sisa order dan menarik DP otomatis, sehingga total tidak dobel", () => {
  const settlement = calculateSettlementInvoice(settlementCredit());
  assert.equal(settlement.kind, "settlement");
  assert.deepEqual(
    settlement.lines.map((line) => [line.lineId, line.quantity]),
    [["item-1", "100.000"]],
  );
  assert.equal(settlement.dpApplied, "499500.00", "the whole verified DP is applied");
  assert.equal(settlement.amountDue, "499500.00");
  assert.equal(Number(settlement.amountDue) + 499500, 999000, "DP + settlement equals the order total");
  assert.equal(Number(settlement.tax) + 49500, 99000, "PPN is not charged twice");
  assert.equal(settlement.dpUnapplied, "0.00");
});

test("Pelunasan setelah satu pengiriman hanya menagih sisa barang dan sisa DP", () => {
  const settlement = calculateSettlementInvoice(
    settlementCredit({ previouslyBilled: [{ lineId: "item-1", quantity: "40" }], priorDpApplied: "249750" }),
  );
  assert.deepEqual(
    settlement.lines.map((line) => line.quantity),
    ["60.000"],
  );
  assert.equal(settlement.dpApplied, "249750.00");
  assert.equal(settlement.amountDue, "349650.00");
});

test("DP yang belum diverifikasi tidak dipotong pada pelunasan, dan dilaporkan", () => {
  const settlement = calculateSettlementInvoice(settlementCredit({ verifiedPayments: "0" }));
  assert.equal(settlement.dpApplied, "0.00");
  assert.equal(settlement.amountDue, "999000.00");
  assert.equal(settlement.dpUnapplied, "499500.00");
  assert.throws(
    () => calculateSettlementInvoice(settlementCredit({ previouslyBilled: [{ lineId: "item-1", quantity: "100" }] })),
    /sudah ditagih/,
  );
});
