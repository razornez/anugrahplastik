/* eslint-disable @typescript-eslint/no-require-imports -- Source contracts for the production sheet. */
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const test = require("node:test");

const source = (relativePath) => readFileSync(resolve(__dirname, "..", relativePath), "utf8");
const actions = source("src/features/operations/production-actions.ts");
const page = source("src/app/admin/transactions/[id]/page.tsx");
const workflow = source("src/features/operations/workflow-actions.ts");
const body = (name) => {
  const start = actions.indexOf(`export async function ${name}`);
  assert.ok(start >= 0, `${name} must exist`);
  const next = actions.indexOf("export async function", start + 1);
  return actions.slice(start, next < 0 ? undefined : next);
};

test("Every production mutation is admin-only, locks the job, refuses closed jobs and writes an audit row", () => {
  assert.match(actions, /^"use server";/);
  // The two pulling actions share createMissingRows, which does the locking and the audit row.
  const shared = actions.slice(actions.indexOf("async function createMissingRows"));
  assert.match(shared, /await lockOpenTransaction\(tx, transactionId\)/);
  assert.match(shared, /insert\(auditLogs\)/);
  for (const name of ["pullProductionRowsFromQuotation", "autofillProductionRows"]) {
    const action = body(name);
    assert.match(action, /await administrator\(\)/, `${name} requires an administrator`);
    assert.match(action, /createMissingRows/, `${name} uses the shared, locked row creation`);
  }
  for (const name of ["addProductionRow", "saveProductionRow", "toggleProductionDone", "deleteProductionRow"]) {
    const action = body(name);
    assert.match(action, /await administrator\(\)/, `${name} requires an administrator`);
    assert.match(action, /lockOpenTransaction|lockedRow/, `${name} locks the transaction row`);
    assert.match(action, /insert\(auditLogs\)/, `${name} is audited`);
  }
  assert.match(actions, /for update/);
  assert.match(actions, /header\.cancelledAt \|\| header\.fulfilmentStatus === "completed"/);
});

test("Rows are pulled from the quotation with the quoted quantity, once per item", () => {
  const pull = actions.slice(
    actions.indexOf("async function createMissingRows"),
    actions.indexOf("export async function pullProductionRowsFromQuotation"),
  );
  assert.match(pull, /plannedQuantity: line\.quantity/);
  assert.match(pull, /ne\(productionBatches\.status, "cancelled"\)/);
  assert.match(pull, /missing = lines\.filter\(\(line\) => !covered\.some/);
  assert.match(pull, /markProductionStarted/);
});

test("There is no release step or planned-quantity input any more", () => {
  assert.doesNotMatch(page, /Lepaskan ke produksi/);
  assert.doesNotMatch(page, /Jumlah rencana/);
  assert.doesNotMatch(page, /Simpan rencana/);
  assert.doesNotMatch(page, /action=\{releaseProduction\}/);
  const shipment = workflow.slice(workflow.indexOf("export async function createShipment"));
  assert.doesNotMatch(shipment.slice(0, 2500), /not_released/, "shipments are gated by finished stock, not release");
  assert.match(actions, /inArray\(businessTransactions\.fulfilmentStatus, \["not_released", "released", "sample"\]\)/);
});

test("Done can be toggled both ways, and finished stock already shipped cannot be taken back", () => {
  const toggle = body("toggleProductionDone");
  assert.match(toggle, /status: "completed",\s*completedQuantity: row\.plannedQuantity/);
  assert.match(toggle, /status: "planned",\s*completedQuantity: null/);
  assert.match(toggle, /assertShipmentsStillCovered/);
  assert.match(body("saveProductionRow"), /if \(finished\)\s*await assertShipmentsStillCovered/);
  assert.match(body("deleteProductionRow"), /assertShipmentsStillCovered/);
  assert.match(actions, /if \(allocated > produced\)/);
  assert.match(actions, /item\.status === "received" \|\| item\.status === "received_partial"/);
});

test("Deleting keeps the row as cancelled so numbering and history stay intact", () => {
  const remove = body("deleteProductionRow");
  assert.match(remove, /set\(\{ status: "cancelled"/);
  assert.doesNotMatch(remove, /\.delete\(productionBatches\)/);
  assert.match(actions, /PRD-\$\{String\(start \+ index\)\.padStart\(2, "0"\)\}/);
});

test("The quotation cannot be replaced once production rows exist", () => {
  const save = workflow.slice(workflow.indexOf("async function persistQuoteDraft"));
  assert.match(save, /ne\(productionBatches\.status, "cancelled"\)/);
  assert.match(save, /setelah tabel produksi diisi/);
});

test("The page renders a spreadsheet-like table with the requested columns", () => {
  assert.match(page, /data-testid="production-table"/);
  const tableStart = page.indexOf('data-testid="production-table"');
  const head = page.slice(tableStart, page.indexOf("</thead>", tableStart));
  for (const column of ["Deskripsi", "Material", "Qty", "Satuan", "Selesai", "Hasil produksi"])
    assert.match(head, new RegExp(`>${column}<`));
  assert.match(page, /item baru dari penawaran/, "the button only adds items the quotation gained later");
  assert.doesNotMatch(page, /Tarik dari penawaran/, "the first fill needs no button any more");
  assert.match(page, /aria-pressed=\{done\}/);
  assert.match(page, /<summary[^>]*grid-sheet__action[^>]*>\s*Hapus\s*<\/summary>/);
});

test("Migration 0051 adds the production result column and ships with the release", () => {
  const migration = source("drizzle/0051_production_result_note.sql");
  assert.match(migration, /ADD COLUMN IF NOT EXISTS "result_note" text/);
  assert.match(migration, /ADD COLUMN IF NOT EXISTS "updated_at"/);
  const journal = JSON.parse(source("drizzle/meta/_journal.json"));
  assert.ok(
    journal.entries.some((entry) => entry.tag === "0051_production_result_note"),
    "0051 stays in the journal",
  );
  assert.match(source("scripts/release/package-linux.sh"), /app\/drizzle\/0051_production_result_note\.sql/);
  assert.match(source("src/lib/database/schema.ts"), /resultNote: text\("result_note"\)/);
});

test("A production table with no active row fills itself from the quotation", () => {
  const auto = body("autofillProductionRows");
  assert.match(auto, /count\(\*\)/);
  assert.match(auto, /ne\(productionBatches\.status, "cancelled"\)/, "deleted rows do not count as rows");
  assert.match(auto, /> 0\) return 0/, "never touches a table that still has an active row");
  assert.match(auto, /transaction\.production_rows_autofilled/);
  assert.match(
    page,
    /active === "production" &&\s*user\.role === "admin" &&\s*!transaction\.batches\.some\(\(batch\) => batch\.status !== "cancelled"\)/,
  );
  assert.match(page, /autofillProductionRows\(id\)/);
});

test("The production table uses the same spreadsheet look as the quotation items", () => {
  assert.match(page, /grid-sheet-scroll/);
  assert.match(page, /className="grid-sheet__no"/, "grey row-number column");
  assert.match(page, /grid-sheet__toggle/);
  const css = source("src/app/admin/admin-design.css");
  const sheet = css.slice(css.indexOf("Production table as a spreadsheet"));
  assert.match(sheet, /--sheet-grid: #d4d4d4/, "same grey grid as the quotation sheet");
  assert.match(sheet, /--sheet-head: #f3f3f3/);
  assert.match(sheet, /--sheet-active: #217346/, "green active-cell frame");
  assert.match(sheet, /outline: 2px solid var\(--sheet-active\)/);
  assert.match(sheet, /\[data-theme="dark"\]/, "dark theme palette");
  assert.match(sheet, /display: table-cell/, "the action cell stays a table cell");
});

test("The quotation items are shown in the same spreadsheet grid, not as a plain list", () => {
  assert.match(page, /data-testid="quote-items-sheet"/);
  const start = page.indexOf('data-testid="quote-items-sheet"');
  const sheet = page.slice(start, page.indexOf('className="transaction-flow-line-summary"', start));
  for (const column of ["Deskripsi", "Material", "Qty", "Satuan", "Harga satuan", "Diskon", "Pajak"])
    assert.match(sheet, new RegExp(`${column}\\s*<`));
  assert.match(sheet, /data-hl=\{`line:\$\{index\}`\}/, "rows keep the highlight hook");
});
