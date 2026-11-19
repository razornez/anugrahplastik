import { calculateQuote, centsText, quoteSnapshotMatches, type QuoteLineInput } from "./quote-math";
import { quotationLetterMatches, readQuotationLetter } from "./quotation-letter";
import { invoiceCountsAsIssued } from "./transaction-status";

export type TransactionStep = "quote" | "order" | "payment" | "production" | "delivery" | "handover";
type Document = { type: string; status: string; version: number; payload: unknown };
type Invoice = { status: string; amount: string; count?: number };
type Entry = { status: string; direction: string; kind: string; amount: string };
type ProductionBatch = {
  status?: string;
  kind?: string;
  plannedQuantity?: string | null;
  completedQuantity?: string | null;
};
export type WorkspaceInput = {
  header: {
    title: string;
    quoteLetter: unknown;
    customerBillingAddress: string | null;
    commercialStatus: string;
    fulfilmentStatus: string;
  };
  lines: QuoteLineInput[];
  invoices: Invoice[];
  entries: Entry[];
  documents: Document[];
  batches: ProductionBatch[];
  shipments: { status: string }[];
};

function cents(value: string) {
  if (!/^\d+(?:\.\d{1,2})?$/.test(value)) throw new Error("Nilai keuangan perlu ditinjau");
  const [whole, fraction = ""] = value.split(".");
  return BigInt(whole) * BigInt(100) + BigInt(fraction.padEnd(2, "0"));
}

/**
 * Amount to prefill when recording a customer payment: the newest issued invoice, but never more than what is
 * still unpaid (payments waiting for a check count as paid, so a repeat entry is not suggested twice).
 * `invoices` is newest first. Returns null when nothing is left to collect or a value needs manual review.
 */
export function suggestedPayment(
  invoices: { status: string; amount: string; invoiceNo: string }[],
  entries: { status: string; direction: string; kind: string; amount: string }[],
) {
  try {
    const issued = invoices.filter((item) => invoiceCountsAsIssued(item.status));
    if (!issued.length) return null;
    const billed = issued.reduce((total, item) => total + cents(item.amount), BigInt(0));
    const paid = customerPayments(entries).reduce((total, item) => total + cents(item.amount), BigInt(0));
    if (billed <= paid) return null;
    const outstanding = billed - paid;
    const latest = cents(issued[0].amount);
    const suggested = latest < outstanding ? latest : outstanding;
    if (suggested <= BigInt(0)) return null;
    return { amount: centsText(suggested).replace(/\.00$/, ""), invoiceNo: issued[0].invoiceNo };
  } catch {
    return null;
  }
}

/**
 * Why an invoice cannot be cancelled, or null when it can. Cancelling keeps the invoice and its PDF as an
 * archive (the number is never reused). It is refused when a payment is recorded that the remaining invoices
 * could not cover, and only the newest issued invoice can go first, so credits between invoices stay intact.
 */
export function invoiceCancelBlocker(
  invoices: { id: string; invoiceNo: string; status: string; amount: string; createdAt: Date }[],
  entries: { status?: string; direction: string; kind: string; amount: string }[],
  invoiceId: string,
) {
  const target = invoices.find((item) => item.id === invoiceId);
  if (!target) return "Invoice tidak ditemukan.";
  if (target.status === "cancelled") return "Invoice ini sudah dibatalkan.";
  if (target.status === "draft") return null;
  if (!invoiceCountsAsIssued(target.status)) return "Invoice dengan status ini tidak dapat dibatalkan.";
  const issued = invoices
    .filter((item) => invoiceCountsAsIssued(item.status))
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  if (issued[0].id !== target.id) return `Batalkan invoice yang lebih baru lebih dulu (${issued[0].invoiceNo}).`;
  try {
    const billedAfter = issued
      .filter((item) => item.id !== target.id)
      .reduce((total, item) => total + cents(item.amount), BigInt(0));
    const paid = customerPayments(entries.map((item) => ({ status: "unverified", ...item }))).reduce(
      (total, item) => total + cents(item.amount),
      BigInt(0),
    );
    if (paid > billedAfter) {
      const rupiah = (value: bigint) =>
        new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", maximumFractionDigits: 0 }).format(
          Number(value / BigInt(100)),
        );
      return `Sudah ada pembayaran ${rupiah(paid)}, sedangkan invoice yang tersisa hanya ${rupiah(billedAfter)}. Batalkan dulu pembayaran yang salah atau berlebih di bagian Pembayaran di bawah, lalu coba lagi.`;
    }
  } catch {
    return "Nilai keuangan perlu ditinjau manual sebelum invoice dibatalkan.";
  }
  return null;
}

type PaymentEntry = { id?: string; status: string; direction: string; kind: string; amount: string; occurredAt?: Date };

/** Payments that still count, whether or not they were checked yet. Voided ones are left out. */
function customerPayments(entries: PaymentEntry[]) {
  return entries.filter(
    (item) => item.direction === "in" && item.kind === "customer_payment" && item.status !== "voided",
  );
}

/** What is still unpaid on the issued invoices ("0" when settled), or null when nothing is invoiced yet. */
export function outstandingPayment(invoices: { status: string; amount: string }[], entries: PaymentEntry[]) {
  try {
    const issued = invoices.filter((item) => invoiceCountsAsIssued(item.status));
    if (!issued.length) return null;
    const billed = issued.reduce((total, item) => total + cents(item.amount), BigInt(0));
    const paid = customerPayments(entries).reduce((total, item) => total + cents(item.amount), BigInt(0));
    return centsText(billed > paid ? billed - paid : BigInt(0));
  } catch {
    return null;
  }
}

/**
 * For every payment that pushes the total received past the total invoiced, the part that is too much.
 * Payments are taken oldest first, so only the payment(s) that cross the line carry the excess.
 */
export function paymentExcesses(invoices: { status: string; amount: string }[], entries: PaymentEntry[]) {
  const result: Record<string, string> = {};
  try {
    const issued = invoices.filter((item) => invoiceCountsAsIssued(item.status));
    if (!issued.length) return result;
    const billed = issued.reduce((total, item) => total + cents(item.amount), BigInt(0));
    let running = BigInt(0);
    const ordered = customerPayments(entries)
      .filter((item): item is PaymentEntry & { id: string } => Boolean(item.id))
      .sort((a, b) => (a.occurredAt?.getTime() ?? 0) - (b.occurredAt?.getTime() ?? 0));
    for (const item of ordered) {
      const amount = cents(item.amount);
      const before = running;
      running += amount;
      if (running > billed) {
        const excess = running - (before > billed ? before : billed);
        result[item.id] = centsText(excess).replace(/\.00$/, "");
      }
    }
  } catch {
    return {};
  }
  return result;
}

export function productionBatchProgress(batches: ProductionBatch[]) {
  const active = batches.filter((batch) => batch.status !== "cancelled");
  const regular = active.filter((batch) => batch.kind !== "sample");
  const unfinished = active.filter((batch) => {
    const planned = Number(batch.plannedQuantity);
    const completed = Number(batch.completedQuantity);
    return (
      batch.status !== "completed" ||
      !batch.plannedQuantity ||
      !batch.completedQuantity ||
      !Number.isFinite(planned) ||
      !Number.isFinite(completed) ||
      completed < planned
    );
  });
  return {
    hasRegular: regular.length > 0,
    unfinished: unfinished.length,
    complete: regular.length > 0 && unfinished.length === 0,
  };
}

export function quotationIsCurrent(input: Pick<WorkspaceInput, "header" | "lines" | "documents">) {
  const latest = input.documents.filter((item) => item.type === "quotation").sort((a, b) => b.version - a.version)[0];
  if (!latest || latest.status !== "ready" || !input.lines.length) return false;
  const payload = latest.payload as { letter?: unknown; quote?: unknown } | null;
  return (
    quotationLetterMatches(
      payload?.letter,
      readQuotationLetter(input.header.quoteLetter, input.header.title, input.header.customerBillingAddress ?? ""),
    ) &&
    quoteSnapshotMatches(
      payload?.quote,
      input.lines.map(
        ({
          description,
          materialLabel,
          mouldingLabel,
          quantity,
          unit,
          unitPrice,
          taxRate,
          taxMethod,
          discountKind,
          discountValue,
        }) => ({
          description,
          materialLabel,
          mouldingLabel,
          quantity,
          unit,
          unitPrice,
          taxRate,
          taxMethod,
          discountKind,
          discountValue,
        }),
      ),
    )
  );
}

export function transactionWorkspace(input: WorkspaceInput) {
  const issued = input.invoices.filter((item) => invoiceCountsAsIssued(item.status));
  const pendingPayment = input.entries.some(
    (item) => item.status === "unverified" && item.direction === "in" && item.kind === "customer_payment",
  );
  let quote: string | null = null;
  let invoice: string | null = null;
  let received: string | null = null;
  let outstanding: string | null = null;
  let overpayment: string | null = null;
  try {
    if (input.lines.length && input.lines.every((line) => line.taxMethod && line.taxMethod !== "legacy"))
      quote = calculateQuote(input.lines).total;
  } catch {
    /* Preserve legacy data; never invent a replacement calculation. */
  }
  try {
    const billed = issued.reduce((total, item) => total + cents(item.amount), BigInt(0));
    const paid = input.entries
      .filter((item) => item.status === "verified" && item.direction === "in" && item.kind === "customer_payment")
      .reduce((total, item) => total + cents(item.amount), BigInt(0));
    invoice = centsText(billed);
    received = centsText(paid);
    outstanding = centsText(billed > paid ? billed - paid : BigInt(0));
    overpayment = centsText(paid > billed ? paid - billed : BigInt(0));
  } catch {
    /* Unknown amounts must be reviewed rather than displayed as zero. */
  }
  const currentQuote = quotationIsCurrent(input);
  const production = productionBatchProgress(input.batches);
  const hasPo = input.documents.some((item) => item.type === "purchase_order");
  let step: TransactionStep;
  // Existing issued invoices/fulfilment remain historical facts even after quotation edits.
  if (input.header.fulfilmentStatus === "completed") step = "handover";
  else if (input.batches.some((batch) => batch.status !== "cancelled")) {
    step = !production.complete
      ? "production"
      : !input.shipments.length || input.shipments.some((item) => item.status === "planned")
        ? "delivery"
        : "handover";
  } else if (issued.length) step = "production";
  else if (hasPo) step = "payment";
  else step = currentQuote ? "order" : "quote";
  const actions: Record<TransactionStep, string> = {
    quote: "Lengkapi dan periksa surat penawaran",
    order: "Catat PO pelanggan",
    payment: "Buat invoice dan catat pembayaran",
    production: "Isi tabel produksi dan tandai barang yang selesai",
    delivery: "Siapkan pengiriman dan surat jalan",
    handover:
      input.header.fulfilmentStatus === "completed"
        ? "Transaksi selesai; arsip tersedia"
        : "Unggah STB bertanda tangan",
  };
  const paymentLabel =
    invoice === null
      ? "Perlu ditinjau"
      : !issued.length
        ? "Belum ada invoice"
        : outstanding === "0.00"
          ? "Invoice terbit lunas"
          : received === "0.00"
            ? "Menunggu pembayaran"
            : "Dibayar sebagian";
  return {
    quote,
    invoice,
    received,
    outstanding,
    overpayment,
    issuedCount: issued.reduce((count, item) => count + (item.count ?? 1), 0),
    pendingPayment,
    currentQuote,
    step,
    action: input.header.commercialStatus === "cancelled" ? "Transaksi dibatalkan; arsip tersedia" : actions[step],
    paymentLabel,
  };
}

export function workspaceMoney(value: string | null) {
  if (value === null) return "Perlu ditinjau";
  const [whole, fraction = "00"] = value.split(".");
  return `Rp ${BigInt(whole).toLocaleString("id-ID")}${fraction === "00" ? "" : `,${fraction}`}`;
}

type StepState = { kind: "waiting" | "progress" | "attention" | "complete"; label: string };

/** Presentation facts, not permissions or an assumed percentage of order completion. */
export function transactionStepStates(input: WorkspaceInput, workspace = transactionWorkspace(input)) {
  const state = (kind: StepState["kind"], label: string): StepState => ({ kind, label });
  const finished = input.header.fulfilmentStatus === "completed";
  const production = productionBatchProgress(input.batches);
  const states: Record<TransactionStep, StepState> = {
    quote: workspace.currentQuote
      ? state("complete", "PDF sesuai rincian")
      : state(input.lines.length ? "attention" : "waiting", input.lines.length ? "Periksa penawaran" : "Belum diisi"),
    order: input.documents.some((item) => item.type === "purchase_order")
      ? state("complete", "PO tersimpan")
      : state("waiting", "Belum ada PO"),
    payment: workspace.pendingPayment
      ? state("attention", "Menunggu verifikasi")
      : workspace.outstanding === null
        ? state("attention", "Perlu ditinjau")
        : !workspace.issuedCount
          ? state("waiting", "Belum ada invoice")
          : workspace.outstanding === "0.00"
            ? state("complete", "Invoice terbit lunas")
            : state("progress", workspace.paymentLabel),
    production: !production.hasRegular
      ? finished
        ? state("progress", "Ditutup tanpa baris produksi")
        : input.batches.some((batch) => batch.status !== "cancelled")
          ? state("progress", "Baru ada sampel")
          : state("waiting", "Tabel produksi belum diisi")
      : production.unfinished
        ? state("progress", `${production.unfinished} baris produksi belum selesai`)
        : state("complete", "Seluruh produksi selesai"),
    delivery: finished
      ? state("complete", "Pekerjaan ditutup")
      : input.shipments.some((item) => ["shipped", "received", "received_partial"].includes(item.status))
        ? state("progress", "Ada barang dikirim")
        : state("waiting", input.shipments.length ? "Pengiriman disiapkan" : "Belum ada pengiriman"),
    handover: finished
      ? state("complete", "Pekerjaan ditutup")
      : input.shipments.some((item) => item.status === "received_partial")
        ? state("attention", "Ada selisih penerimaan")
        : input.shipments.some((item) => item.status === "received")
          ? state("progress", "Bukti terima tercatat")
          : state("waiting", "Menunggu bukti terima"),
  };
  if (input.header.commercialStatus === "cancelled") {
    for (const step of Object.keys(states) as TransactionStep[]) states[step] = state("waiting", "Arsip transaksi");
  }
  return states;
}
