/* eslint-disable @typescript-eslint/no-require-imports -- Node test contract. */
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const Module = require("node:module");
const { join } = require("node:path");
const test = require("node:test");
const ts = require("typescript");

function load(relative) {
  const filename = join(__dirname, "..", relative);
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  loaded.paths = module.paths;
  loaded.require = (id) => (id.startsWith("./") ? load("src/features/operations/" + id.slice(2) + ".ts") : require(id));
  loaded._compile(
    ts.transpileModule(readFileSync(filename, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText,
    filename,
  );
  return loaded.exports;
}

const { documentLabelCatalog, resolveLabels, fillLabel } = load("src/features/operations/document-labels.ts");
const files = {
  quotation: "penawaran-docgen.html",
  invoice: "invoice-resmi-docgen.html",
  delivery: "surat-jalan-docgen.html",
  handover: "bast-docgen.html",
};
// Wording that already has its own field in the editor, so it is not part of the label catalog.
const ownFields = new Set(["signatureLabel", "closing", "receiptInstruction", "acceptanceStatement"]);
const unescape = (value) => value.replaceAll("&amp;", "&").replace(/\s+/g, " ").trim();

for (const [kind, file] of Object.entries(files)) {
  test(`${kind}: every fixed wording in the template is editable and matches its default`, () => {
    const html = readFileSync(join(__dirname, "../docs/templates", file), "utf8");
    const markers = [...html.matchAll(/<!--L:(\w+)-->([\s\S]*?)<!--\/L-->/g)].map((match) => ({
      key: match[1],
      text: unescape(match[2]),
    }));
    const catalog = new Map(documentLabelCatalog[kind].map((item) => [item.key, item]));
    for (const marker of markers) {
      if (ownFields.has(marker.key)) continue;
      const item = catalog.get(marker.key);
      assert.ok(item, `${file} marker ${marker.key} has no catalog entry`);
      assert.equal(marker.text, item.text, `${file} ${marker.key} differs from the catalog default`);
    }
    for (const item of documentLabelCatalog[kind].filter((entry) => entry.inHtml))
      assert.ok(
        markers.some((marker) => marker.key === item.key),
        `${file} is missing the marker for ${item.key}`,
      );
    assert.doesNotMatch(
      html,
      /Demikian|Bapak\/Ibu|Berikut rincian|Hormat kami|Kepada Yth/,
      "no Indonesian wording left",
    );
  });
}

test("Saved wording wins, blank wording falls back to the default, {tokens} are filled", () => {
  const labels = resolveLabels("invoice", { label_bill_to: "Invoiced To", label_due_date: "   " });
  assert.equal(labels.label_bill_to, "Invoiced To");
  assert.equal(labels.label_due_date, "Due Date");
  assert.equal(fillLabel("Revision {n}", { n: 3 }), "Revision 3");
  assert.equal(fillLabel("Order {unknown}", { n: 3 }), "Order {unknown}");
});

test("The render-data builders print the saved wording", () => {
  const { invoiceSummaryRows, invoiceKindTitle } = load("src/features/operations/invoice-render-data.ts");
  assert.equal(invoiceKindTitle("dp", { label_kind_dp: "ADVANCE INVOICE" }), "ADVANCE INVOICE");
  assert.equal(invoiceKindTitle("dp"), "DOWN PAYMENT INVOICE");
  const preview = {
    kind: "final",
    lines: [],
    gross: "100.00",
    discount: "0.00",
    goodsSubtotal: "100.00",
    subtotal: "100.00",
    dpp: "91.67",
    tax: "11.00",
    dpApplied: "0.00",
    amountDue: "111.00",
  };
  const rows = invoiceSummaryRows(preview, { label_grand_total: "Amount Due", label_total_price: "Subtotal" });
  assert.equal(rows[0][0], "Subtotal");
  assert.equal(rows.at(-1)[0], "Amount Due");
});
