/* eslint-disable @typescript-eslint/no-require-imports -- Source contracts for the surat jalan sheet. */
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const test = require("node:test");

const source = (relativePath) => readFileSync(resolve(__dirname, "..", relativePath), "utf8");
const workflow = source("src/features/operations/workflow-actions.ts");
const form = source("src/components/transaction-shipment-form.tsx");
const between = (start, end) => {
  const from = workflow.indexOf(start);
  assert.ok(from >= 0, `${start} must exist`);
  const to = workflow.indexOf(end, from + start.length);
  return workflow.slice(from, to < 0 ? undefined : to);
};

test("'Same as quotation' is resolved on the server from the saved quotation letter", () => {
  const resolver = between("async function resolveShipmentRecipient", "async function applyManualDeliveryNumber");
  assert.match(resolver, /quotationLetterSchema\.safeParse\(header\?\.quoteLetter\)/);
  assert.match(resolver, /address: letter\.data\.recipientAddress/);
  assert.match(form, /<input name="address" type="hidden" value=\{addressMode === "custom" \? address : ""\} \/>/);
  for (const action of ["export async function createShipment", "export async function updatePlannedShipment"])
    assert.match(between(action, "export async function"), /resolveShipmentRecipient\(tx, transactionId/);
});

test("A typed surat jalan number is unique, audited, and moves the official counter forward", () => {
  const apply = between("async function applyManualDeliveryNumber", "async function operationsUser");
  assert.match(apply, /eq\(shipments\.deliveryNo, deliveryNo\)/);
  assert.match(apply, /sudah dipakai pengiriman lain/);
  assert.match(apply, /greatest\(\$\{deliveryNumberCounters\.lastValue\}, \$\{official\.sequence\}\)/);
  const update = between("export async function updatePlannedShipment", "export type ShipmentActionState");
  assert.match(
    update,
    /const nextDeliveryNo = deliveryNo \|\| shipment\.deliveryNo;/,
    "a blank field keeps the number",
  );
  assert.match(update, /previousDeliveryNo: shipment\.deliveryNo/);
});

test("The ship date replaces the planned time, and the Delivery Order field is gone", () => {
  const parse = between("function parseShipmentForm", "type DatabaseTransaction");
  assert.doesNotMatch(parse, /rencana pengiriman/i);
  assert.match(parse, /field\(formData, "shipDate"\)/);
  assert.doesNotMatch(form, /deliveryOrderNo/);
  assert.doesNotMatch(form, /datetime-local/);
  assert.match(form, /type="date"/);
});

test("Only the chosen packaging columns are stored, and the form renders a spreadsheet-like table", () => {
  const parse = between("function parseShipmentForm", "type DatabaseTransaction");
  assert.match(parse, /allowed\.has\(key\) && value/);
  assert.match(parse, /Nama kolom kemasan tidak boleh ganda/);
  assert.match(form, /data-testid="shipment-table"/);
  for (const column of ["Deskripsi", "Material", "Qty", "Satuan", "Keterangan"])
    assert.match(form, new RegExp(`<th scope="col">${column}</th>`));
  assert.match(form, /\+ Kolom kemasan/);
  assert.match(form, /Sesuai surat penawaran/);
  assert.match(form, /Alamat berbeda \(tulis manual\)/);
});

test("The invoice form warns before submit when the order is already fully billed", () => {
  const invoiceForm = source("src/components/transaction-invoice-form.tsx");
  assert.match(invoiceForm, /Order ini sudah ditagih penuh/);
  assert.match(invoiceForm, /melebihi sisa order yang belum ditagih/);
  assert.match(invoiceForm, /verifikasi pembayaran DP dahulu/);
  assert.match(invoiceForm, /calculateQuote\(props\.lines\)\.total/);
  const action = workflow.slice(workflow.indexOf("export async function createTransactionInvoice"));
  assert.match(action, /Jumlah invoice baru melebihi nilai order/, "the server guard stays as the final authority");
});

test("The quotation autosaves in place with the same rules as the save button", () => {
  const save = between("async function persistQuoteDraft", "export async function saveQuoteDraft");
  assert.match(save, /setelah tabel produksi diisi/, "business rules live in the shared core");
  const auto = between("export async function autosaveQuoteDraft", "export async function saveProductionTargetDate");
  assert.match(auto, /await persistQuoteDraft\(formData\)/);
  assert.match(auto, /Perubahan disimpan/);
  assert.doesNotMatch(auto, /redirect\(/, "autosave must not navigate or scroll the page");
  const editor = source("src/components/transaction-quote-editor.tsx");
  assert.match(editor, /autosaveQuoteDraft\(new FormData\(form\)\)/);
  assert.match(editor, /form\.checkValidity\(\)/, "incomplete rows are never sent");
  assert.match(
    editor,
    /!touched\.current \|\| currentJson === savedJson\.current/,
    "a restored draft is not saved untouched",
  );
  assert.match(editor, /role="status"/);
});

test("The delivery form is laid out in sections with the shared spreadsheet grid for the items", () => {
  assert.match(form, /className="transaction-shipment-form shipment-form"/);
  for (const heading of ["Surat jalan", "Alamat pengiriman", "Barang yang dikirim", "Pengantaran"])
    assert.match(form, new RegExp(`${heading}\\s*</h4>`));
  assert.match(form, /className="grid-sheet grid-sheet--shipment"/);
  assert.match(form, /className="grid-sheet__no"/, "row numbers like the quotation sheet");
  assert.match(form, /shipment-form__choice/, "address choice is a segmented control");
  assert.match(form, /shipment-form__footer/);
  const css = source("src/app/admin/admin-design.css");
  assert.match(css, /\.shipment-form__grid \{[^}]*grid-template-columns: repeat\(2/);
});

test("A new delivery order starts with the next number and the company as sender; driver, plate and note are optional", () => {
  assert.match(form, /initialDeliveryNo \|\| \(shipmentId \? "" : suggestedDeliveryNo\)/);
  assert.match(form, /senderName: defaultSenderName/);
  for (const label of ["Nama supir", "Nomor polisi kendaraan", "Catatan pengiriman"])
    assert.match(form, new RegExp(`${label}\\s*<em className="shipment-form__optional">\\(opsional\\)`));
  assert.doesNotMatch(form, /name="(driverName|vehiclePlate|note)"[^>]*\brequired\b/);
  const page = source("src/app/admin/transactions/[id]/page.tsx");
  assert.match(page, /defaultSenderName=\{companyName\}/);
  assert.match(page, /getInvoiceIssuer\(\)\)\?\.legalName/);
});

test("Restoring an old draft with an empty number or sender fills the automatic defaults back in", () => {
  assert.match(form, /setDeliveryNo\(draft\.deliveryNo \|\| initialDeliveryNumber\)/);
  assert.match(form, /senderName: initialDetails\.senderName/);
});
