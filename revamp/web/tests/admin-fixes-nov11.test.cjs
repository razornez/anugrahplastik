/* eslint-disable @typescript-eslint/no-require-imports -- Node test contract. */
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const test = require("node:test");

const read = (file) => readFileSync(join(__dirname, "..", file), "utf8");

test("Every PIN field is its own positioned box, so the invisible input cannot cover the page", () => {
  const css = read("src/app/admin/admin-design.css");
  assert.match(css, /\n\.pin-input \{\s*position: relative;\s*\}/);
  assert.match(css, /\.profile-page \.pin-input > input \{[^}]*position: absolute;[^}]*inset: 0;/);
});

test("Switching the PDF template type resets the editor instead of keeping the old type's values", () => {
  const page = read("src/app/admin/settings/templates/page.tsx");
  assert.match(page, /<DocumentTemplateEditor\s+key=\{kind\}/);
  const documents = read("src/features/operations/document-templates.ts");
  assert.match(documents, /z\.ZodError/, "a validation failure becomes a sentence, not raw JSON");
});

test("Document numbers can be changed, but never below a number that is already printed", () => {
  const actions = read("src/features/operations/document-settings-actions.ts");
  assert.match(actions, /export async function updateDocumentCounter/);
  assert.match(actions, /if \(lastValue < highest\)/);
  assert.match(actions, /\.for\("update"\)/, "the counter row is locked while it is changed");
  assert.match(actions, /counter_changed/, "every change is audited");
  const page = read("src/app/admin/settings/documents/page.tsx");
  assert.match(page, /action=\{updateDocumentCounter\}/);
  assert.match(page, /counter-too-low/);
});

test("A customer PO that is a PDF can be mailed like the other documents", () => {
  const source = read("src/features/integrations/document-email-source.ts");
  assert.match(source, /"purchase_order"\]\.includes\(document\.type\)/);
  assert.match(source, /Hanya PO berformat PDF/);
  const page = read("src/app/admin/transactions/[id]/page.tsx");
  assert.match(page, /document\.type === "purchase_order" && documentIsPdf\(document\)/);
});

test("An issued invoice can be printed again from its stored snapshot without recalculating money", () => {
  const actions = read("src/features/operations/workflow-actions.ts");
  const start = actions.indexOf("export async function reissueInvoicePdf");
  const body = actions.slice(start, actions.indexOf("export async function retryDocumentGeneration"));
  assert.ok(start > 0);
  assert.doesNotMatch(
    body,
    /calculate(Quote|DpInvoice|DeliveryInvoice|SettlementInvoice)/,
    "amounts are never recalculated",
  );
  assert.match(body, /invoice-reissue-legacy/, "old snapshots get a clear message instead of a crash");
  assert.match(body, /invoice_pdf_reissued/);
  assert.match(read("src/app/admin/transactions/[id]/page.tsx"), /action: reissueInvoicePdf/);
});

test("The template editor has a draggable, keyboard-friendly divider that is remembered", () => {
  const editor = read("src/components/document-template-editor.tsx");
  assert.match(editor, /role="separator"/);
  assert.match(editor, /setPointerCapture/, "dragging keeps working over the preview frame");
  assert.match(editor, /ArrowLeft/);
  assert.match(editor, /template-editor-split/, "the chosen width is remembered");
  const css = read("src/app/admin/admin-design.css");
  assert.match(css, /--template-split/);
  assert.match(css, /\.document-template-splitter \{[^}]*cursor: col-resize/);
});

test("Recording a payment is one form: amount, optional proof file and note, one button", () => {
  const form = read("src/components/transaction-payment-form.tsx");
  assert.match(form, /payment_proof/, "the proof is uploaded as part of the same submit");
  assert.match(form, /recordTransactionPayment/);
  assert.match(form, /crypto\.randomUUID\(\)/, "one key per payment prevents double recording");
  assert.match(form, /storedProof/, "a retry reuses the proof that is already stored");
  assert.equal((form.match(/type="file"/g) ?? []).length, 1);
  const page = read("src/app/admin/transactions/[id]/page.tsx");
  assert.match(page, /<TransactionPaymentForm/);
  assert.doesNotMatch(page, /Unggah bukti transfer|Catat untuk diperiksa/, "the old two-step form is gone");
});

test("Payments recorded by an administrator are confirmed at once; sales entries still wait for a check", () => {
  const actions = readFileSync(join(__dirname, "..", "src/features/operations/actions.ts"), "utf8");
  assert.match(actions, /const autoVerified = user\.role === "admin"/);
  assert.match(actions, /status: "verified" as const, verifiedBy: user\.id, verifiedAt: now/);
  assert.match(actions, /if \(autoVerified\) await refreshPaymentStatus\(tx, input\.transactionId\)/);
  assert.match(actions, /paymentStatus: "payment_recorded"/, "sales entries keep the waiting status");
  const form = readFileSync(join(__dirname, "..", "src/components/transaction-payment-form.tsx"), "utf8");
  assert.match(form, /langsung terkonfirmasi/);
});

test("Payment rows show the transfer proof in the viewer modal and warn about overpayment; no old-proof picker", () => {
  const form = read("src/components/transaction-payment-form.tsx");
  assert.doesNotMatch(form, /Atau pakai bukti/, "the old-proof picker is gone");
  assert.match(form, /melebihi sisa tagihan/);
  const page = read("src/app/admin/transactions/[id]/page.tsx");
  assert.match(page, /title=\{`Bukti transfer · \$\{money\(entry\.amount\)\}`\}/);
  assert.match(page, /Melebihi total tagihan/);
});
