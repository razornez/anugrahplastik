import { z } from "zod";
import { defaultLabels, fillLabel } from "./document-labels";

const optionalCount = z.string().regex(/^$|^[1-9]\d{0,6}$/, "Isi bilangan bulat positif atau kosong.");
const optionalWeight = z.string().regex(/^$|^\d{1,9}(?:\.\d{1,3})?$/, "Isi kg dengan maksimal 3 desimal.");
const packagingKey = z.string().regex(/^[a-z0-9_-]{1,24}$/);

/**
 * Per item packaging values. `packaging` holds the editable columns (Sacks, Plastic Packs, …);
 * the fixed fields remain so shipments saved before editable columns keep printing correctly.
 */
export const shipmentLogisticsSchema = z.object({
  karungCount: optionalCount.optional().default(""),
  packCount: optionalCount.optional().default(""),
  piecesPerPack: optionalCount.optional().default(""),
  grossKg: optionalWeight.optional().default(""),
  netKg: optionalWeight.optional().default(""),
  packaging: z
    .record(packagingKey, z.string().trim().max(40, "Isi kemasan maksimal 40 karakter."))
    .optional()
    .default({}),
  remark: z.string().trim().max(300),
});

export const packagingColumnSchema = z.object({
  key: packagingKey,
  label: z.string().trim().min(1, "Nama kolom kemasan wajib diisi.").max(40),
});

export const defaultPackagingColumns = [
  { key: "karung", label: "Sacks" },
  { key: "pack", label: "Plastic Packs" },
];

export const deliveryDetailsSchema = z.object({
  recipientContactId: z.string().max(80).optional().default(""),
  deliveryAddressId: z.string().max(80).optional().default(""),
  // The separate Delivery Order number was retired: the surat jalan number is the delivery order number.
  deliveryOrderNo: z.string().trim().max(80).optional().default(""),
  addressMode: z.enum(["quotation", "custom"]).optional().default("custom"),
  packagingColumns: z.array(packagingColumnSchema).max(6).optional(),
  senderName: z.string().trim().max(120),
  driverName: z.string().trim().max(120),
  receiverSignatureName: z.string().trim().max(120),
  vehiclePlate: z.string().trim().max(32),
  note: z.string().trim().max(1500),
});

export type ShipmentLogistics = z.infer<typeof shipmentLogisticsSchema>;
export type DeliveryDetails = z.infer<typeof deliveryDetailsSchema>;
export type PackagingColumn = z.infer<typeof packagingColumnSchema>;

export const emptyLogistics: ShipmentLogistics = {
  karungCount: "",
  packCount: "",
  piecesPerPack: "",
  grossKg: "",
  netKg: "",
  packaging: {},
  remark: "",
};

export const emptyDeliveryDetails: DeliveryDetails = {
  recipientContactId: "",
  deliveryAddressId: "",
  deliveryOrderNo: "",
  addressMode: "custom",
  packagingColumns: undefined,
  senderName: "",
  driverName: "",
  receiverSignatureName: "",
  vehiclePlate: "",
  note: "",
};

export function readShipmentLogistics(value: unknown): ShipmentLogistics {
  const parsed = shipmentLogisticsSchema.safeParse(value);
  return parsed.success ? parsed.data : emptyLogistics;
}

export function readDeliveryDetails(value: unknown): DeliveryDetails {
  const parsed = deliveryDetailsSchema.safeParse(value);
  return parsed.success ? parsed.data : emptyDeliveryDetails;
}

/** Columns chosen for a shipment; shipments saved before editable columns use the defaults. */
export function packagingColumnsFor(details: DeliveryDetails): PackagingColumn[] {
  return details.packagingColumns ?? defaultPackagingColumns;
}

const count = (value: string) => new Intl.NumberFormat("id-ID", { maximumFractionDigits: 3 }).format(Number(value));

/** Value for one packaging column, falling back to the fixed fields of older shipments. */
export function packagingValue(logistics: ShipmentLogistics, key: string) {
  const value = logistics.packaging[key];
  if (value !== undefined) return value;
  if (key === "karung") return logistics.karungCount ? count(logistics.karungCount) : "";
  if (key === "pack") {
    const pack = logistics.packCount ? count(logistics.packCount) : "";
    return logistics.piecesPerPack ? `${pack ? `${pack} × ` : ""}${count(logistics.piecesPerPack)} pcs/pack` : pack;
  }
  return "";
}

export function validateShipmentLogistics(logistics: ShipmentLogistics, quantity: string, unit: string) {
  if (logistics.grossKg && logistics.netKg && Number(logistics.grossKg) < Number(logistics.netKg)) {
    throw new Error("Berat bruto tidak boleh lebih kecil dari berat neto.");
  }
  if (unit.toLowerCase() === "pcs" && logistics.packCount && logistics.piecesPerPack) {
    if (Number(logistics.packCount) * Number(logistics.piecesPerPack) !== Number(quantity)) {
      throw new Error("Jumlah pack × isi per pack harus sama dengan jumlah pcs yang dikirim.");
    }
  }
}

export function shipmentPackError(logistics: ShipmentLogistics, quantity: string, unit: string) {
  if (unit.toLowerCase() !== "pcs" || !logistics.packCount || !logistics.piecesPerPack || !quantity) return null;
  const packed = Number(logistics.packCount) * Number(logistics.piecesPerPack);
  const shipped = Number(quantity);
  if (packed === shipped) return null;
  return `${logistics.packCount} pack × ${logistics.piecesPerPack} pcs = ${new Intl.NumberFormat("id-ID").format(packed)} pcs, sedangkan jumlah dikirim ${new Intl.NumberFormat("id-ID").format(shipped)} pcs. Sesuaikan jumlah, pack, atau isi per pack.`;
}

const months = ["I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X", "XI", "XII"];

export function formatDeliveryNumber(value: number, date: Date) {
  if (!Number.isSafeInteger(value) || value < 1 || value > 999999) throw new Error("Nomor surat jalan tidak valid.");
  const month = Number(new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Jakarta", month: "numeric" }).format(date));
  const year = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Jakarta", year: "numeric" }).format(date);
  return `SJ/AMB/${String(value).padStart(3, "0")}/${months[month - 1]}/${year}`;
}

/** A typed surat jalan number; uppercase letters, digits, and simple separators only. */
export const manualDeliveryNumberSchema = z
  .string()
  .trim()
  .max(80, "Nomor surat jalan maksimal 80 karakter.")
  .regex(
    /^$|^[A-Za-z0-9][A-Za-z0-9 ./-]*$/,
    "Nomor surat jalan hanya boleh berisi huruf, angka, spasi, titik, / dan -.",
  );

/** The running sequence of an official-format number, so a typed number can move the counter forward. */
export function officialDeliverySequence(value: string): { sequence: number; year: number } | null {
  const match = /^SJ\/AMB\/(\d{1,6})\/(?:I|II|III|IV|V|VI|VII|VIII|IX|X|XI|XII)\/(\d{4})$/.exec(value.trim());
  if (!match) return null;
  const sequence = Number(match[1]);
  return sequence > 0 ? { sequence, year: Number(match[2]) } : null;
}

function html(value: string) {
  return value.replace(/[&<>"']/g, (character) => {
    const replacements: Record<string, string> = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };
    return replacements[character];
  });
}

const labelDefaults = defaultLabels("delivery");

export function deliveryRenderData(input: {
  number: string;
  version: number;
  issuedAt: Date;
  shipDate?: Date | null;
  customerName: string;
  recipientName: string;
  address: string;
  poNo: string;
  details: DeliveryDetails;
  lines: { description: string; material?: string; quantity: string; unit: string; logistics: ShipmentLogistics }[];
  issuer: { legalName: string; address: string; phone: string; email: string; website: string; logoDataUri: string };
  /** Wording saved in the active template version (see document-labels.ts). */
  labels?: Record<string, string>;
}) {
  const columns = packagingColumnsFor(input.details);
  const shipDate = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Jakarta", dateStyle: "long" }).format(
    input.shipDate ?? input.issuedAt,
  );
  return {
    nomor_surat_jalan: input.number,
    versi:
      input.version > 1
        ? fillLabel(input.labels?.label_revision ?? labelDefaults.label_revision, { n: input.version })
        : (input.labels?.label_first_issue ?? labelDefaults.label_first_issue),
    tanggal: new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Jakarta", dateStyle: "long" }).format(input.issuedAt),
    tanggal_kirim: shipDate,
    // Older published templates still read this key; it now carries the ship date, not a plan.
    jadwal_pengiriman: shipDate,
    nama_pelanggan: input.customerName,
    penerima: input.recipientName,
    alamat: input.address,
    nomor_po: input.poNo,
    nomor_do: "",
    nama_pengirim: input.details.senderName,
    nama_supir: input.details.driverName,
    nama_penerima_ttd: input.details.receiverSignatureName,
    nomor_polisi: input.details.vehiclePlate,
    catatan: input.details.note,
    penerbit: input.issuer.legalName,
    alamat_penerbit: input.issuer.address,
    telepon_penerbit: input.issuer.phone,
    email_penerbit: input.issuer.email,
    situs_penerbit: input.issuer.website,
    logo: input.issuer.logoDataUri,
    kepala_kemasan: columns.map((column) => `<th class="packaging">${html(column.label)}</th>`).join(""),
    baris_barang: input.lines
      .map((item, index) => {
        const packaging = columns
          .map((column) => `<td class="packaging">${html(packagingValue(item.logistics, column.key))}</td>`)
          .join("");
        return `<tr><td>${index + 1}</td><td>${html(item.description)}</td><td>${html(item.material ?? "")}</td><td class="number">${count(item.quantity)}</td><td>${html(item.unit)}</td>${packaging}<td>${html(item.logistics.remark)}</td></tr>`;
      })
      .join(""),
    // Compatibility fields for existing dummy templates until the new version is published.
    pekerjaan: input.lines.map((item) => item.description).join(", "),
    barang: input.lines
      .map((item, index) => `${index + 1}. ${item.description} - ${count(item.quantity)} ${item.unit}`)
      .join("\n"),
  };
}
