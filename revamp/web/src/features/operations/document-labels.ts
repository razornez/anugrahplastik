import type { DocumentTemplateKind } from "./document-template-shared";

/**
 * Every fixed piece of wording on a PDF, so the owner can change all of it from the Template menu.
 * `text` is the default. Labels marked `inHtml` are wrapped as <!--L:key-->text<!--/L--> in docs/templates;
 * the others are built in code (summary rows, fallbacks, document titles) and are read from the same settings.
 * Values may contain {name} tokens where the hint says so.
 */
export type DocumentLabel = { key: string; text: string; hint: string; group: string; inHtml: boolean };

const html = (group: string, key: string, text: string, hint: string): DocumentLabel => ({
  key,
  text,
  hint,
  group,
  inHtml: true,
});
const code = (group: string, key: string, text: string, hint: string): DocumentLabel => ({
  key,
  text,
  hint,
  group,
  inHtml: false,
});

const info = "Judul dan keterangan";
const columns = "Judul kolom tabel";
const totals = "Ringkasan harga";
const terms = "Ketentuan";
const closing = "Penutup dan tanda tangan";
const auto = "Teks otomatis (muncul sesuai kondisi)";

const discount = [
  code(columns, "label_discount", "Discount", "Judul kolom dan baris diskon (hanya tampil bila ada diskon)"),
];
const versions = [
  code(auto, "label_first_issue", "First issue", "Keterangan versi pertama"),
  code(auto, "label_revision", "Revision {n}", "Keterangan revisi, {n} = nomor revisi"),
];

export const documentLabelCatalog: Record<DocumentTemplateKind, DocumentLabel[]> = {
  quotation: [
    html(info, "label_date", "Date", "Tanggal surat"),
    html(info, "label_number", "Number", "Nomor surat"),
    html(info, "label_subject", "Subject", "Perihal"),
    html(info, "label_attachments", "Attachments", "Lampiran"),
    html(info, "label_to", "To", "Kepada"),
    html(info, "label_attn", "Attn:", "Untuk perhatian"),
    html(
      info,
      "label_intro",
      "Dear Sir/Madam, we are pleased to submit our price quotation. The items and prices are listed below.",
      "Kalimat sebelum tabel barang",
    ),
    html(columns, "label_col_no", "No", "Kolom nomor urut"),
    html(columns, "label_col_product", "Product / Work", "Kolom nama barang atau pekerjaan"),
    html(columns, "label_col_moulding", "Moulding", "Kolom moulding"),
    html(columns, "label_col_material", "Material", "Kolom material"),
    html(columns, "label_col_quantity", "Quantity", "Kolom jumlah"),
    html(columns, "label_col_unit_price", "Unit Price", "Kolom harga satuan"),
    html(columns, "label_col_total_price", "Total Price", "Kolom total harga"),
    ...discount,
    html(totals, "label_total_price", "Total Price", "Baris total harga"),
    code(totals, "label_total_after_discount", "Total Price After Discount", "Baris total setelah diskon"),
    html(totals, "label_dpp", "DPP Nilai Lain", "Baris dasar pengenaan pajak"),
    html(totals, "label_grand_total", "Grand Total", "Baris total akhir"),
    code(totals, "label_tax_mixed", "PPN as per each item's method", "Keterangan pajak bila metode tiap item berbeda"),
    code(totals, "label_tax_none", "No PPN", "Keterangan bila tanpa pajak"),
    code(totals, "label_tax_dpp", "PPN 12% × DPP nilai lain 11/12", "Keterangan pajak metode DPP nilai lain"),
    code(totals, "label_tax_standard", "PPN 12% × net price", "Keterangan pajak metode standar"),
    code(totals, "label_tax_review", "Tax needs review", "Keterangan bila metode pajak belum ditinjau"),
    html(terms, "label_terms_title", "Terms & Notes", "Judul bagian ketentuan"),
    html(terms, "label_validity", "Validity", "Masa berlaku"),
    html(terms, "label_freight", "Freight", "Ongkos kirim"),
    html(terms, "label_payment_dp", "Payment (DP)", "Cara pembayaran"),
    html(terms, "label_lead_time", "Lead Time", "Waktu pengerjaan"),
    html(terms, "label_notes", "Notes", "Catatan"),
    html(closing, "label_internal_no", "Internal transaction number:", "Awal catatan kaki"),
    html(
      closing,
      "label_attachments_note",
      "· The attachments listed above form part of this PDF.",
      "Akhir catatan kaki",
    ),
    code(auto, "label_not_specified", "Not specified", "Bila isian belum diisi"),
    code(auto, "label_address_missing", "Recipient address not available", "Bila alamat penerima kosong"),
    code(auto, "label_as_agreed", "As agreed in writing", "Bila syarat belum ditulis"),
    code(auto, "label_no_notes", "No additional notes.", "Bila catatan kosong"),
    code(auto, "label_no_attachments", "No attachments.", "Bila tidak ada lampiran"),
    ...versions,
  ],
  invoice: [
    html(info, "label_bill_to", "Bill To", "Judul blok pelanggan"),
    html(info, "label_invoice_details", "Invoice Details", "Judul blok rincian invoice"),
    html(info, "label_date", "Date", "Tanggal"),
    html(info, "label_due_date", "Due Date", "Jatuh tempo"),
    html(info, "label_po_number", "PO Number", "Nomor PO"),
    html(info, "label_transaction", "Transaction", "Nomor transaksi"),
    html(columns, "label_col_no", "No", "Kolom nomor urut"),
    html(columns, "label_col_description", "Description", "Kolom deskripsi"),
    html(columns, "label_col_material", "Material", "Kolom material"),
    html(columns, "label_col_quantity", "Quantity", "Kolom jumlah"),
    html(columns, "label_col_unit", "Unit", "Kolom satuan"),
    html(columns, "label_col_price", "Price", "Kolom harga"),
    html(columns, "label_col_total_price", "Total Price", "Kolom total harga"),
    ...discount,
    code(totals, "label_total_price", "Total Price", "Baris total harga"),
    code(totals, "label_total_after_discount", "Total Price After Discount", "Baris total setelah diskon"),
    code(totals, "label_less_dp", "Less Down Payment (DP)", "Baris pengurang uang muka"),
    code(totals, "label_dpp", "DPP Nilai Lain", "Baris dasar pengenaan pajak"),
    code(totals, "label_ppn", "PPN 12% × DPP Nilai Lain", "Baris pajak"),
    code(totals, "label_grand_total", "Grand Total", "Baris total akhir"),
    code(totals, "label_grand_total_dp", "Grand Total DP", "Baris total akhir invoice uang muka"),
    code(info, "label_kind_dp", "DOWN PAYMENT INVOICE", "Judul invoice uang muka"),
    code(info, "label_kind_settlement", "SETTLEMENT INVOICE", "Judul invoice pelunasan"),
    code(info, "label_kind_final", "INVOICE", "Judul invoice biasa"),
    html(terms, "label_payment_terms", "Payment Terms", "Judul syarat pembayaran"),
    html(
      closing,
      "label_footer_tax_note",
      "This commercial invoice is not an official tax invoice (faktur pajak).",
      "Catatan kaki, kalimat pertama",
    ),
    html(closing, "label_footer_npwp", "Issuer NPWP:", "Catatan kaki, sebelum NPWP penerbit"),
    html(
      closing,
      "label_footer_quote_number",
      "Please quote the invoice number when confirming payment.",
      "Catatan kaki, kalimat terakhir",
    ),
    code(
      auto,
      "label_note_dp_items",
      "The items above are the order reference; this invoice bills the down payment only.",
      "Catatan di bawah tabel (invoice uang muka)",
    ),
    code(
      auto,
      "label_note_settlement_items",
      "Remaining items of the order, less the down payment already invoiced.",
      "Catatan di bawah tabel (pelunasan)",
    ),
    code(
      auto,
      "label_note_delivery_items",
      "Items billed for this delivery.",
      "Catatan di bawah tabel (invoice pengiriman)",
    ),
    code(
      auto,
      "label_note_dp_reference",
      "Order value {total} including PPN; this invoice bills the down payment only.",
      "Catatan nilai order, {total} = nilai order",
    ),
    code(auto, "label_not_specified", "Not specified", "Bila isian belum diisi"),
    code(auto, "label_address_missing", "Address not provided", "Bila alamat pelanggan kosong"),
  ],
  delivery: [
    html(info, "label_customer", "Customer", "Pelanggan"),
    html(info, "label_receiver_pic", "Receiver PIC", "PIC penerima"),
    html(info, "label_delivery_address", "Delivery Address", "Alamat pengiriman"),
    html(info, "label_delivery_date", "Delivery Date", "Tanggal kirim"),
    html(info, "label_po_number", "PO Number", "Nomor PO"),
    html(info, "label_intro", "Dear Sir/Madam, please receive the goods listed below:", "Kalimat sebelum tabel barang"),
    html(columns, "label_col_no", "No", "Kolom nomor urut"),
    html(columns, "label_col_description", "Description", "Kolom deskripsi"),
    html(columns, "label_col_material", "Material", "Kolom material"),
    html(columns, "label_col_qty", "Qty", "Kolom jumlah"),
    html(columns, "label_col_unit", "Unit", "Kolom satuan"),
    html(columns, "label_col_remark", "Remark", "Kolom keterangan"),
    html(terms, "label_notes", "Notes:", "Catatan"),
    html(terms, "label_driver", "Driver:", "Supir"),
    html(terms, "label_vehicle_plate", "Vehicle plate:", "Nomor polisi"),
    html(closing, "label_sig_sender", "Sender", "Tanda tangan pengirim"),
    html(closing, "label_sig_driver", "Driver", "Tanda tangan supir"),
    html(
      closing,
      "label_footer_static",
      "A printed name is not a signature or proof of receipt. Receipt is still recorded through the handover receipt.",
      "Catatan kaki",
    ),
    ...versions,
  ],
  handover: [
    html(info, "label_customer", "Customer", "Pelanggan"),
    html(info, "label_date", "Date", "Tanggal"),
    html(info, "label_receiver_destination", "Receiver / destination", "Penerima atau tujuan"),
    html(info, "label_delivery_ref", "Delivery note / shipment", "Nomor surat jalan atau pengiriman"),
    html(info, "label_place", "Place of receipt", "Lokasi penerimaan"),
    html(info, "label_po_number", "PO Number", "Nomor PO"),
    html(
      info,
      "label_intro",
      "Below are the goods handed over, to be checked together. The received column shows the quantity recorded for this receipt.",
      "Kalimat sebelum tabel barang",
    ),
    html(columns, "label_col_no", "No", "Kolom nomor urut"),
    html(columns, "label_col_description", "Description", "Kolom deskripsi"),
    html(columns, "label_col_sacks", "Sacks", "Kolom karung"),
    html(columns, "label_col_packs", "Plastic Packs", "Kolom pack atau plastik"),
    html(columns, "label_col_delivered", "Delivered", "Kolom jumlah dikirim"),
    html(columns, "label_col_received", "Received", "Kolom jumlah diterima"),
    html(columns, "label_col_net", "Net (kg)", "Kolom berat bersih"),
    html(columns, "label_col_remark", "Remark", "Kolom keterangan"),
    html(terms, "label_condition", "Condition:", "Kondisi barang"),
    html(terms, "label_notes", "Notes:", "Catatan"),
    html(terms, "label_driver", "Driver:", "Supir"),
    html(terms, "label_vehicle_number", "Vehicle number:", "Nomor kendaraan"),
    html(closing, "label_sig_handed", "Handed over by", "Tanda tangan yang menyerahkan"),
    html(closing, "label_sig_sender", "Sender / driver", "Tanda tangan pengirim atau supir"),
    html(
      closing,
      "label_footer_static",
      "A printed name is not a signature. This PDF does not yet prove the goods were received; upload the signed copy separately.",
      "Catatan kaki",
    ),
    code(auto, "label_condition_good", "Good", "Kondisi baik"),
    code(auto, "label_condition_partial", "Partial", "Kondisi sebagian"),
    code(auto, "label_condition_damaged", "Damaged", "Kondisi rusak"),
    ...versions,
  ],
};

export function defaultLabels(kind: DocumentTemplateKind) {
  return Object.fromEntries(documentLabelCatalog[kind].map((item) => [item.key, item.text])) as Record<string, string>;
}

/** Defaults overridden by whatever the owner saved in the active template version. */
export function resolveLabels(kind: DocumentTemplateKind, config?: Record<string, unknown> | null) {
  const labels = defaultLabels(kind);
  for (const key of Object.keys(labels)) {
    const value = config?.[key];
    if (typeof value === "string" && value.trim()) labels[key] = value.trim();
  }
  return labels;
}

/** Replaces {name} tokens in a label with real values. */
export function fillLabel(text: string, values: Record<string, string | number>) {
  return text.replace(/\{(\w+)\}/g, (token, key: string) => (key in values ? String(values[key]) : token));
}
