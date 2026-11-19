/* eslint-disable @typescript-eslint/no-require-imports -- Isolated Node test loads TypeScript without a build. */
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const Module = require("node:module");
const { join } = require("node:path");
const test = require("node:test");
const ts = require("typescript");

const filename = join(__dirname, "../src/features/operations/delivery-note.ts");
const loaded = new Module(filename, module);
loaded.filename = filename;
loaded.paths = module.paths;
loaded.require = (id) => (id === "./document-labels" ? require("./helpers/document-labels.cjs") : require(id));
loaded._compile(
  ts.transpileModule(readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText,
  filename,
);
const {
  deliveryDetailsSchema,
  deliveryRenderData,
  emptyDeliveryDetails,
  emptyLogistics,
  formatDeliveryNumber,
  manualDeliveryNumberSchema,
  officialDeliverySequence,
  packagingColumnsFor,
  packagingValue,
  readDeliveryDetails,
  readShipmentLogistics,
  shipmentLogisticsSchema,
  validateShipmentLogistics,
} = loaded.exports;

test("nomor surat jalan resmi memakai bulan romawi Jakarta", () => {
  assert.equal(formatDeliveryNumber(32, new Date("2026-05-29T08:00:00+07:00")), "SJ/AMB/032/V/2026");
  assert.equal(formatDeliveryNumber(1, new Date("2027-01-01T00:00:00+07:00")), "SJ/AMB/001/I/2027");
  assert.throws(() => formatDeliveryNumber(0, new Date()), /tidak valid/);
});

test("kemasan dan berat opsional, tetapi nilai negatif serta rincian tak cocok ditolak", () => {
  assert.equal(shipmentLogisticsSchema.safeParse(emptyLogistics).success, true);
  assert.equal(deliveryDetailsSchema.safeParse(emptyDeliveryDetails).success, true);
  assert.equal(shipmentLogisticsSchema.safeParse({ ...emptyLogistics, grossKg: "-1" }).success, false);
  assert.throws(
    () => validateShipmentLogistics({ ...emptyLogistics, grossKg: "9", netKg: "10" }, "100", "pcs"),
    /bruto/,
  );
  assert.throws(
    () => validateShipmentLogistics({ ...emptyLogistics, packCount: "2", piecesPerPack: "40" }, "100", "pcs"),
    /Jumlah pack/,
  );
  assert.doesNotThrow(() =>
    validateShipmentLogistics({ ...emptyLogistics, packCount: "2", piecesPerPack: "50" }, "100", "pcs"),
  );
  assert.doesNotThrow(() =>
    validateShipmentLogistics({ ...emptyLogistics, packCount: "2", piecesPerPack: "40" }, "100", "set"),
  );
});

test("render surat mempertahankan isian kosong dan mengamankan HTML barang", () => {
  const data = deliveryRenderData({
    number: "UJI-001",
    version: 2,
    issuedAt: new Date("2026-09-29T08:00:00+07:00"),
    customerName: "PT Contoh",
    recipientName: "PT Contoh",
    address: "Bandung",
    poNo: "",
    details: emptyDeliveryDetails,
    lines: [
      {
        description: "Barang <script>",
        quantity: "100.000",
        unit: "pcs",
        logistics: { ...emptyLogistics, packCount: "2", piecesPerPack: "50" },
      },
    ],
    issuer: {
      legalName: "CV Contoh",
      address: "Bandung",
      phone: "000",
      email: "uji@example.invalid",
      website: "contoh.invalid",
      logoDataUri: "data:image/png;base64,abc",
    },
  });
  assert.equal(data.nomor_po, "");
  assert.equal(data.nomor_do, "");
  assert.match(data.baris_barang, /Barang &lt;script&gt;/);
  assert.doesNotMatch(data.baris_barang, /<script>/);
  assert.match(
    data.baris_barang,
    /<td class="number">100<\/td><td>pcs<\/td>/,
    "quantity and unit are separate columns",
  );
  assert.match(data.baris_barang, /2 × 50 pcs\/pack/, "a legacy pack count still prints under the default column");
  assert.equal(data.kepala_kemasan, '<th class="packaging">Sacks</th><th class="packaging">Plastic Packs</th>');
  assert.match(data.versi, /Revision 2/);
});

test("kolom kemasan dapat diganti nama, ditambah, dan dihapus per surat jalan", () => {
  const data = deliveryRenderData({
    number: "SJ/AMB/007/XI/2026",
    version: 1,
    issuedAt: new Date("2026-11-10T02:00:00Z"),
    customerName: "PT Contoh",
    recipientName: "PT Contoh",
    address: "Bandung",
    poNo: "TANPA PO",
    details: {
      ...emptyDeliveryDetails,
      packagingColumns: [
        { key: "pack", label: "Plastik <b>" },
        { key: "col-bruto", label: "Bruto (kg)" },
      ],
    },
    lines: [
      {
        description: "Spacer",
        material: "PP",
        quantity: "5000",
        unit: "SET",
        logistics: { ...emptyLogistics, karungCount: "9", packaging: { pack: "50", "col-bruto": "120" } },
      },
    ],
    issuer: {
      legalName: "CV Contoh",
      address: "Bandung",
      phone: "000",
      email: "uji@example.invalid",
      website: "contoh.invalid",
      logoDataUri: "",
    },
  });
  assert.equal(
    data.kepala_kemasan,
    '<th class="packaging">Plastik &lt;b&gt;</th><th class="packaging">Bruto (kg)</th>',
  );
  assert.match(data.baris_barang, /<td>Spacer<\/td><td>PP<\/td><td class="number">5\.000<\/td><td>SET<\/td>/);
  assert.match(data.baris_barang, /<td class="packaging">50<\/td><td class="packaging">120<\/td>/);
  assert.doesNotMatch(data.baris_barang, />9</, "a removed Karung column is not printed");
  assert.equal(data.nomor_do, "", "the Delivery Order number is retired");
});

test("nomor surat jalan manual divalidasi dan nomor resmi dikenali untuk memajukan counter", () => {
  assert.equal(manualDeliveryNumberSchema.parse(" SJ/AMB/015/XI/2026 "), "SJ/AMB/015/XI/2026");
  assert.equal(manualDeliveryNumberSchema.parse(""), "");
  assert.throws(() => manualDeliveryNumberSchema.parse("SJ<script>"));
  assert.deepEqual(officialDeliverySequence("SJ/AMB/015/XI/2026"), { sequence: 15, year: 2026 });
  assert.equal(officialDeliverySequence("SJ-MANUAL-1"), null);
  assert.equal(officialDeliverySequence("SJ/AMB/000/XI/2026"), null);
});

test("detail pengiriman lama tetap terbaca dan memakai kolom kemasan default", () => {
  const legacy = readDeliveryDetails({ ...emptyDeliveryDetails, packagingColumns: undefined, deliveryOrderNo: "DO-9" });
  assert.equal(legacy.addressMode, "custom");
  assert.deepEqual(packagingColumnsFor(legacy), [
    { key: "karung", label: "Sacks" },
    { key: "pack", label: "Plastic Packs" },
  ]);
  const legacyLogistics = readShipmentLogistics({
    karungCount: "3",
    packCount: "",
    piecesPerPack: "",
    grossKg: "",
    netKg: "",
    remark: "",
  });
  assert.equal(packagingValue(legacyLogistics, "karung"), "3");
});
