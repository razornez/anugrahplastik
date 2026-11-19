/* eslint-disable @typescript-eslint/no-require-imports -- Compile pure TypeScript fixtures without a build. */
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const Module = require("node:module");
const { resolve } = require("node:path");
const test = require("node:test");
const ts = require("typescript");

function load(relativePath) {
  const filename = resolve(__dirname, "..", relativePath);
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

const source = (relativePath) => readFileSync(resolve(__dirname, "..", relativePath), "utf8");
const { formatCustomerAddress, formatCustomerAddressLines, customerProfileComplete } = load(
  "src/features/operations/customer-profile.ts",
);

const address = (overrides = {}) => ({
  kind: "billing",
  label: "Kantor",
  countryCode: "ID",
  countryName: "Indonesia",
  addressLine: "Perum Lebak Wangi Asri Blok A2 No.16",
  provinceCode: "32",
  provinceName: "Jawa Barat",
  regencyCode: "32.04",
  regencyName: "Kabupaten Bandung",
  districtCode: "32.04.13",
  districtName: "Banjaran",
  villageCode: "32.04.13.2002",
  villageName: "Banjaran Wetan",
  postalCode: "40377",
  isDefault: true,
  isStructured: true,
  ...overrides,
});

test("Indonesian addresses are uppercase and ordered desa, kec., kab., provinsi on narrow lines", () => {
  assert.deepEqual(formatCustomerAddressLines(address()), [
    "PERUM LEBAK WANGI ASRI BLOK A2 NO.16",
    "DESA BANJARAN WETAN, KEC. BANJARAN",
    "KAB. BANDUNG, PROV. JAWA BARAT 40377",
  ]);
  assert.equal(formatCustomerAddress(address()), formatCustomerAddressLines(address()).join("\n"));
});

test("Kelurahan and kota are named from the official region codes, without doubled prefixes", () => {
  const city = address({
    regencyName: "Kota Bandung",
    villageCode: "32.73.01.1001",
    villageName: "Sukaluyu",
    districtName: "Cibeunying Kaler",
  });
  assert.deepEqual(formatCustomerAddressLines(city).slice(1), [
    "KEL. SUKALUYU, KEC. CIBEUNYING KALER",
    "KOTA BANDUNG, PROV. JAWA BARAT 40377",
  ]);
  const prefixed = address({ villageName: "Desa Banjaran Wetan", districtName: "Kecamatan Banjaran" });
  assert.equal(formatCustomerAddressLines(prefixed)[1], "DESA BANJARAN WETAN, KECAMATAN BANJARAN");
});

test("Free-form and foreign addresses keep only what was written", () => {
  const free = address({
    addressLine: "Jl. Soekarno Hatta 100\nBandung",
    villageName: "",
    districtName: "",
    regencyName: "",
    provinceName: "",
    postalCode: "",
    isStructured: false,
  });
  assert.deepEqual(formatCustomerAddressLines(free), ["JL. SOEKARNO HATTA 100", "BANDUNG"], "typed line breaks stay");
  assert.deepEqual(
    formatCustomerAddressLines(address({ addressLine: "  Jl.   Asia  Afrika \r\n\r\n No. 8 " })).slice(0, 2),
    ["JL. ASIA AFRIKA", "NO. 8"],
  );
  assert.deepEqual(
    formatCustomerAddressLines(address({ countryCode: "SG", countryName: "Singapore", addressLine: "1 Main St" })),
    ["1 MAIN ST", "SINGAPORE"],
  );
  assert.deepEqual(formatCustomerAddressLines(null), []);
});

test("Email and phone are optional for a complete customer profile", () => {
  const profile = {
    name: "Bapak Andi",
    taxId: "",
    status: "active",
    contacts: [{ name: "Bapak Andi", position: "", email: "", phone: "", isPrimary: true }],
    billingAddress: address(),
    deliveryAddresses: [],
  };
  assert.equal(customerProfileComplete(profile), true);
  const actions = source("src/features/operations/customer-profile-actions.ts");
  assert.doesNotMatch(actions, /Isi email atau telepon PIC/);
  const dialog = source("src/components/customer-profile-dialog.tsx");
  assert.match(dialog, /Email <small>\(opsional\)<\/small>/);
  assert.match(dialog, /Telepon \/ WhatsApp <small>\(opsional\)<\/small>/);
});

test("Related inbox emails are never matched on an empty customer email", () => {
  const service = source("src/features/operations/service.ts");
  assert.match(
    service,
    /header\.customerEmail\?\.trim\(\) \? eq\(csEmails\.fromAddress, header\.customerEmail\) : undefined/,
  );
  assert.doesNotMatch(service, /header\.customerEmail \?\? ""/);
});

test("Editing a formatted address does not duplicate the old region names", () => {
  const actions = source("src/features/operations/customer-document-actions.ts");
  const free = actions.slice(actions.indexOf("const freeAddress"), actions.indexOf("const billingAddress ="));
  assert.match(free, /formatCustomerAddress\(previousAddress\) === addressLine/);
  for (const field of ["villageName", "districtName", "regencyName", "provinceName"])
    assert.match(free, new RegExp(`${field}: ""`), `${field} must be cleared for an edited address`);
  assert.match(free, /isStructured: false/);
});

test("Refreshing a transaction from the customer master is locked, audited, and refused after an invoice", () => {
  const actions = source("src/features/operations/customer-document-actions.ts");
  const refresh = actions.slice(actions.indexOf("export async function refreshCustomerFromMaster"));
  assert.match(refresh, /for update/);
  assert.match(refresh, /"issued", "sent", "partial", "paid", "overdue"/);
  assert.match(refresh, /Invoice sudah terbit/);
  assert.match(refresh, /snapshotCustomerProfile\(target\.customerId, profile\)/);
  assert.match(refresh, /recipientAddress/);
  assert.match(refresh, /customer\.snapshot_refreshed_from_master/);
  const page = source("src/app/admin/transactions/[id]/page.tsx");
  assert.match(
    page,
    /\{!hasInvoice \? \([\s\S]*?<CustomerMasterRefreshButton transactionId=\{transaction\.header\.id\} \/>/,
  );
});

test("An order without a PO is recorded once as a file-less PO note printed as TANPA PO", () => {
  const workflow = source("src/features/operations/workflow-actions.ts");
  const action = workflow.slice(
    workflow.indexOf("export async function recordOrderWithoutPo"),
    workflow.indexOf("export async function createProductionBatch"),
  );
  assert.match(workflow, /const withoutPoNumber = "TANPA PO";/);
  assert.doesNotMatch(workflow, /export const withoutPoNumber/, "use-server files may only export async functions");
  assert.match(action, /type: "purchase_order"/);
  assert.match(action, /documentNo: withoutPoNumber/);
  assert.match(action, /payload: \{ kind: "note", note: note\.data \}/);
  assert.match(action, /if \(existing\) return;/);
  assert.match(action, /transaction\.order_without_po_recorded/);
  const page = source("src/app/admin/transactions/[id]/page.tsx");
  assert.match(page, /<form action=\{recordOrderWithoutPo\}/);
  assert.match(page, /"po-note-saved":/);
});
