import {
  moneyCents,
  type calculateDeliveryInvoice,
  type calculateDpInvoice,
  type calculateSettlementInvoice,
} from "./invoice-math";
import { centsText } from "./quote-math";
import { defaultLabels, fillLabel } from "./document-labels";

type Preview =
  | ReturnType<typeof calculateDeliveryInvoice>
  | ReturnType<typeof calculateDpInvoice>
  | ReturnType<typeof calculateSettlementInvoice>;
type Issuer = {
  legalName: string;
  address: string;
  phone: string;
  email: string;
  website: string;
  taxId: string;
  bankName: string;
  bankAccountNo: string;
  bankAccountName: string;
  signerName: string;
  signerTitle: string;
};

const escapeHtml = (text: string) =>
  text.replace(
    /[&<>"']/g,
    (value) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[value] ?? value,
  );
// Whole rupiah print without ",00"; real cents are still shown.
const rupiah = (value: string) =>
  new Intl.NumberFormat("id-ID", {
    style: "currency",
    currency: "IDR",
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(Number(value));
// Quantities are stored with three decimals; "40.000" must print as 40, not forty thousand.
const quantity = (value: string) => new Intl.NumberFormat("id-ID", { maximumFractionDigits: 3 }).format(Number(value));
const percent = (value: string) => new Intl.NumberFormat("id-ID", { maximumFractionDigits: 2 }).format(Number(value));

type Labels = Record<string, string>;
const defaults = defaultLabels("invoice");
/** The wording comes from the active template version; without it the English defaults print. */
const word = (labels: Labels | undefined, key: string) => labels?.[key] ?? defaults[key];

export function invoiceKindTitle(kind: Preview["kind"], labels?: Labels) {
  return word(
    labels,
    kind === "dp" ? "label_kind_dp" : kind === "settlement" ? "label_kind_settlement" : "label_kind_final",
  );
}

/** True when any discount applies; otherwise the discount column and rows are left out of the invoice. */
export function invoiceHasDiscount(preview: Preview) {
  const lines = preview.kind === "dp" ? preview.referenceLines : preview.lines;
  return moneyCents(preview.discount) > BigInt(0) || lines.some((line) => moneyCents(line.discount) > BigInt(0));
}

/** Summary rows in the order the owner specified; nothing is printed below the grand total. */
export function invoiceSummaryRows(preview: Preview, labels?: Labels) {
  const dpLabel = preview.kind === "dp" ? (preview.dpPercent ? ` (DP ${percent(preview.dpPercent)}%)` : " (DP)") : "";
  const rows: Array<[string, string, boolean?]> = [
    [`${word(labels, "label_total_price")}${dpLabel}`, rupiah(preview.gross)],
  ];
  if (invoiceHasDiscount(preview))
    rows.push(
      [word(labels, "label_discount"), rupiah(preview.discount)],
      [word(labels, "label_total_after_discount"), rupiah(preview.goodsSubtotal)],
    );
  // The DP is deducted before tax: after-discount value minus the remaining tax basis.
  if (preview.kind !== "dp" && moneyCents(preview.dpApplied) > BigInt(0))
    rows.push([
      word(labels, "label_less_dp"),
      `− ${rupiah(centsText(moneyCents(preview.goodsSubtotal) - moneyCents(preview.subtotal)))}`,
    ]);
  rows.push(
    [word(labels, "label_dpp"), rupiah(preview.dpp)],
    [word(labels, "label_ppn"), rupiah(preview.tax)],
    [
      word(labels, preview.kind === "dp" ? "label_grand_total_dp" : "label_grand_total"),
      rupiah(preview.amountDue),
      true,
    ],
  );
  return rows;
}

export function invoiceRenderData(input: {
  number: string;
  date: Date;
  dueAt: Date;
  transactionNo: string;
  title: string;
  customerName: string;
  customerAddress: string;
  customerTaxId: string;
  poNumber: string;
  terms: string;
  preview: Preview;
  issuer: Issuer | null;
  logoDataUrl?: string;
  /** Wording saved in the active template version (see document-labels.ts). */
  labels?: Labels;
}) {
  const labels = input.labels;
  const lines = input.preview.kind === "dp" ? input.preview.referenceLines : input.preview.lines;
  const hasDiscount = invoiceHasDiscount(input.preview);
  const rows = lines
    .map((line, index) => {
      const discountLabel =
        line.discountKind === "percent" && Number(line.discount) > 0
          ? `${rupiah(line.discount)} (${escapeHtml(line.discountValue ?? "0")}%)`
          : rupiah(line.discount);
      return `<tr><td>${index + 1}</td><td>${escapeHtml(line.description)}</td><td>${escapeHtml(line.materialName || "-")}</td><td class="number">${quantity(line.quantity)}</td><td>${escapeHtml(line.unit ?? "")}</td><td class="money">${rupiah(line.unitPrice)}</td><td class="money">${rupiah(line.gross)}</td>${hasDiscount ? `<td class="money">${discountLabel}</td>` : ""}</tr>`;
    })
    .join("");
  const summary = invoiceSummaryRows(input.preview, labels)
    .map(
      ([label, value, grand]) =>
        `<tr${grand ? ' class="grand"' : ""}><th>${escapeHtml(label)}</th><td>${escapeHtml(value)}</td></tr>`,
    )
    .join("");
  const date = (value: Date) =>
    value.toLocaleDateString("en-GB", { timeZone: "Asia/Jakarta", day: "numeric", month: "long", year: "numeric" });
  const issuer = input.issuer;
  return {
    nomor_invoice: input.number,
    tanggal: date(input.date),
    jatuh_tempo: date(input.dueAt),
    nomor_transaksi: input.transactionNo,
    nomor_po: input.poNumber || word(labels, "label_not_specified"),
    jenis_tagihan: invoiceKindTitle(input.preview.kind, labels),
    pekerjaan: input.title,
    nama_pelanggan: input.customerName,
    alamat_pelanggan: input.customerAddress || word(labels, "label_address_missing"),
    npwp_pelanggan: input.customerTaxId || word(labels, "label_not_specified"),
    kepala_diskon: hasDiscount ? `<th>${escapeHtml(word(labels, "label_discount"))}</th>` : "",
    baris_barang: rows,
    ringkasan: summary,
    catatan_referensi:
      input.preview.kind === "dp"
        ? fillLabel(word(labels, "label_note_dp_reference"), { total: rupiah(input.preview.referenceTotal) })
        : "",
    label_total_harga: input.preview.kind === "dp" ? "Total Price (DP)" : "Total Price",
    label_subtotal: "Total Price After Discount",
    total_harga: rupiah(input.preview.gross),
    diskon: rupiah(input.preview.discount),
    nilai_setelah_diskon: rupiah(input.preview.goodsSubtotal),
    ppn_barang: rupiah(input.preview.goodsTax),
    total_barang: rupiah(input.preview.goodsTotal),
    dpp: rupiah(input.preview.subtotal),
    dpp_nilai_lain: rupiah(input.preview.dpp),
    ppn: rupiah(input.preview.tax),
    dp_diterapkan: rupiah(input.preview.dpApplied),
    grand_total: rupiah(input.preview.amountDue),
    total_tagihan: rupiah(input.preview.amountDue),
    total: rupiah(input.preview.amountDue), // Legacy dummy DocGen template still expects {{total}}.
    catatan_item:
      input.preview.kind === "dp"
        ? word(labels, "label_note_dp_items")
        : input.preview.kind === "settlement"
          ? word(labels, "label_note_settlement_items")
          : word(labels, "label_note_delivery_items"),
    syarat_bayar: input.terms,
    penerbit: issuer?.legalName || "ISSUER IDENTITY NOT YET APPROVED",
    alamat_penerbit: issuer?.address || "Issuer address not verified",
    telepon_penerbit: issuer?.phone || "",
    email_penerbit: issuer?.email || "",
    situs_penerbit: issuer?.website || "",
    npwp_penerbit: issuer?.taxId || "",
    bank: issuer?.bankName || "Bank not verified",
    nomor_rekening: issuer?.bankAccountNo || "",
    nama_rekening: issuer?.bankAccountName || "",
    penanda_tangan: issuer?.signerName || "Not assigned",
    jabatan: issuer?.signerTitle || "",
    logo: input.logoDataUrl?.startsWith("data:image/") ? `<img alt="" src="${escapeHtml(input.logoDataUrl)}" />` : "",
  };
}
