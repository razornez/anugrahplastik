"use client";

import { SubmitButton } from "@/components/submit-button";
import { useCallback, useMemo, useState } from "react";
import {
  calculateDeliveryInvoice,
  calculateDpInvoice,
  calculateSettlementInvoice,
  moneyCents,
  type InvoiceQuantity,
  type InvoiceSourceLine,
} from "@/features/operations/invoice-math";
import { invoiceHasDiscount, invoiceKindTitle, invoiceSummaryRows } from "@/features/operations/invoice-render-data";
import { createTransactionInvoice } from "@/features/operations/workflow-actions";
import { calculateQuote, centsText } from "@/features/operations/quote-math";
import { CustomerDocumentProfileSheet } from "@/components/customer-document-profile-sheet";
import type { CustomerDocumentProfileInput } from "@/features/operations/customer-document-profile";
import { useTransactionDraft } from "@/components/use-transaction-draft";
import { RupiahInput } from "@/components/rupiah-input";

type IssuedInvoice = {
  kind: string;
  amount: string;
  dpApplied: string;
  snapshot: unknown;
  shipmentId: string | null;
};

type Kind = "dp" | "final" | "settlement";
type Shipment = { id: string; referenceNo: string; status: string; items: InvoiceQuantity[] };
type InvoiceDraft = {
  kind: Kind;
  dpMode: "percent" | "amount";
  dpValue: string;
  shipmentId: string;
  dpApplied: string;
  terms: string;
  dueDate: string;
  taxConfirmed: boolean;
};

const rupiah = (value: string | number) =>
  new Intl.NumberFormat("id-ID", {
    style: "currency",
    currency: "IDR",
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(Number(value));
const quantity = (value: string) => new Intl.NumberFormat("id-ID", { maximumFractionDigits: 3 }).format(Number(value));
const dpTerms = "Pembayaran sesuai tanggal jatuh tempo pada invoice ini.";
const finalTerms = "Pelunasan setelah pengiriman, maksimal 14 hari sejak invoice dan dokumen serah terima diterima.";

export function TransactionInvoiceForm(props: {
  transactionId: string;
  lines: InvoiceSourceLine[];
  invoices: IssuedInvoice[];
  shipments: Shipment[];
  verifiedPayments: string;
  customerName: string;
  customerAddress: string;
  poNumber: string;
  canGenerate: boolean;
  customerProfile: CustomerDocumentProfileInput;
  documentSettingsHref: string;
  orderHref: string;
  defaultPaymentTerms?: string;
}) {
  const [kind, setKind] = useState<Kind>("dp");
  const [dpMode, setDpMode] = useState<"percent" | "amount">("percent");
  const [dpValue, setDpValue] = useState("");
  const [shipmentId, setShipmentId] = useState("");
  const [dpApplied, setDpApplied] = useState("0");
  const configuredTerms = props.defaultPaymentTerms?.trim() || dpTerms;
  const [terms, setTerms] = useState(configuredTerms);
  const [dueDate, setDueDate] = useState("");
  const [taxConfirmed, setTaxConfirmed] = useState(false);
  const initialDraft = useMemo<InvoiceDraft>(
    () => ({
      kind: "dp",
      dpMode: "percent",
      dpValue: "",
      shipmentId: "",
      dpApplied: "0",
      terms: configuredTerms,
      dueDate: "",
      taxConfirmed: false,
    }),
    [configuredTerms],
  );
  const restoreDraft = useCallback((draft: InvoiceDraft) => {
    setKind(draft.kind);
    setDpMode(draft.dpMode ?? "percent");
    setDpValue(draft.dpValue ?? "");
    setShipmentId(draft.shipmentId);
    setDpApplied(draft.dpApplied);
    setTerms(draft.terms);
    setDueDate(draft.dueDate);
    setTaxConfirmed(draft.taxConfirmed);
  }, []);
  const { restored, discard } = useTransactionDraft({
    key: props.transactionId + ":invoice",
    value: { kind, dpMode, dpValue, shipmentId, dpApplied, terms, dueDate, taxConfirmed },
    initial: initialDraft,
    restore: restoreDraft,
  });
  const preview = useMemo(() => {
    try {
      if (props.lines.some((line) => line.taxMethod === "legacy")) {
        throw new Error("Metode pajak lama perlu ditinjau dahulu di langkah Penawaran.");
      }
      // The server refuses invoices beyond the order value; say so here instead of failing on submit.
      const orderTotal = moneyCents(calculateQuote(props.lines).total);
      const alreadyBilled = props.invoices.reduce((total, invoice) => total + moneyCents(invoice.amount), BigInt(0));
      const remaining = orderTotal > alreadyBilled ? orderTotal - alreadyBilled : BigInt(0);
      if (remaining === BigInt(0))
        return `Order ini sudah ditagih penuh (${rupiah(centsText(alreadyBilled))} dari ${rupiah(centsText(orderTotal))}). Tidak ada sisa untuk invoice baru.`;
      const checked = <T extends { amountDue: string; dpUnapplied?: string }>(result: T) => {
        if (moneyCents(result.amountDue) > remaining)
          return (
            `Tagihan ini (${rupiah(result.amountDue)}) melebihi sisa order yang belum ditagih (${rupiah(centsText(remaining))}).` +
            (result.dpUnapplied && moneyCents(result.dpUnapplied) > BigInt(0)
              ? " Penyebabnya DP belum dipotong karena pembayarannya belum diverifikasi; verifikasi pembayaran DP dahulu."
              : "")
          );
        return result;
      };
      if (kind === "dp")
        return dpValue ? checked(calculateDpInvoice(props.lines, { mode: dpMode, value: dpValue })) : null;
      const snapshots = props.invoices.map(
        (invoice) =>
          invoice.snapshot as {
            kind?: string;
            lines?: InvoiceQuantity[];
            dpp?: string;
            tax?: string;
          } | null,
      );
      const sum = (values: string[]) =>
        centsText(values.reduce((total, value) => total + moneyCents(value), BigInt(0)));
      const dpInvoices = props.invoices.filter((invoice) => invoice.kind === "dp");
      const credit = {
        lines: props.lines,
        previouslyBilled: snapshots.flatMap((snapshot) =>
          snapshot?.kind && snapshot.kind !== "dp" ? (snapshot.lines ?? []) : [],
        ),
        priorDpApplied: sum(props.invoices.map((invoice) => invoice.dpApplied)),
        dpIssued: sum(dpInvoices.map((invoice) => invoice.amount)),
        dpDpp: sum(snapshots.filter((snapshot) => snapshot?.kind === "dp").map((snapshot) => snapshot?.dpp ?? "0")),
        dpTax: sum(snapshots.filter((snapshot) => snapshot?.kind === "dp").map((snapshot) => snapshot?.tax ?? "0")),
        verifiedPayments: props.verifiedPayments,
      };
      if (kind === "settlement") return checked(calculateSettlementInvoice(credit));
      const shipment = props.shipments.find((item) => item.id === shipmentId);
      if (!shipment) return null;
      return checked(calculateDeliveryInvoice({ ...credit, shipment: shipment.items, dpApplied }));
    } catch (error) {
      return error instanceof Error ? error.message : "Perhitungan belum tersedia.";
    }
  }, [
    kind,
    dpMode,
    dpValue,
    shipmentId,
    dpApplied,
    props.lines,
    props.shipments,
    props.invoices,
    props.verifiedPayments,
  ]);
  const ready = !!preview && typeof preview !== "string";
  // The PO record itself is the proof; its number is optional and can be added later.
  const prerequisitesReady = props.canGenerate && Boolean(props.customerAddress);
  const readinessId = `invoice-readiness-${props.transactionId}`;
  const showDiscount = ready ? invoiceHasDiscount(preview) : false;
  const previewLines = ready ? (preview.kind === "dp" ? preview.referenceLines : preview.lines) : [];
  return (
    <form
      action={createTransactionInvoice}
      className="transaction-flow-form transaction-invoice-form"
      data-controlled-draft="true"
    >
      <input name="transactionId" type="hidden" value={props.transactionId} />
      {restored ? (
        <div className="transaction-draft-restored" role="status">
          <span>Draft belum disimpan dipulihkan.</span>
          <button onClick={discard} type="button">
            Buang draft
          </button>
        </div>
      ) : null}
      <div className="transaction-invoice-sheet">
        {/* Column titles for the wide, spreadsheet-like layout; phones keep a label on every field. */}
        <div aria-hidden="true" className="transaction-invoice-sheet__head">
          <span>Jenis tagihan</span>
          <span>{kind === "dp" ? "DP dihitung dari" : kind === "final" ? "Pengiriman yang ditagih" : "Cakupan"}</span>
          <span>
            {kind === "dp"
              ? dpMode === "percent"
                ? "Besar DP (%)"
                : "Besar DP sebelum PPN (Rp)"
              : kind === "final"
                ? "DP diterapkan (Rp)"
                : "Potongan DP"}
          </span>
          <span>Jatuh tempo</span>
        </div>
        <div className="transaction-invoice-sheet__row">
          <label>
            <span className="transaction-invoice-sheet__label">Jenis tagihan</span>
            <select
              name="kind"
              onChange={(event) => {
                const next = event.target.value as Kind;
                setKind(next);
                setTerms((current) =>
                  current === configuredTerms || current === dpTerms || current === finalTerms
                    ? next === "dp"
                      ? configuredTerms
                      : props.defaultPaymentTerms?.trim() || finalTerms
                    : current,
                );
              }}
              value={kind}
            >
              <option value="dp">Uang muka (DP)</option>
              <option value="final">Barang yang sudah dikirim</option>
              <option value="settlement">Pelunasan (sisa order)</option>
            </select>
          </label>
          {kind === "dp" ? (
            <>
              <label>
                <span className="transaction-invoice-sheet__label">DP dihitung dari</span>
                <select
                  name="dpMode"
                  onChange={(event) => {
                    setDpMode(event.target.value as "percent" | "amount");
                    setDpValue("");
                  }}
                  value={dpMode}
                >
                  <option value="percent">Persen (%) dari total setelah diskon</option>
                  <option value="amount">Nominal (Rp) sebelum PPN</option>
                </select>
              </label>
              {dpMode === "percent" ? (
                <label>
                  <span className="transaction-invoice-sheet__label">Besar DP (%)</span>
                  <input
                    inputMode="decimal"
                    max="100"
                    min="0.01"
                    name="dpValue"
                    onChange={(event) => setDpValue(event.target.value)}
                    placeholder="mis. 50"
                    required
                    step="0.01"
                    type="number"
                    value={dpValue}
                  />
                </label>
              ) : (
                <label>
                  <span className="transaction-invoice-sheet__label">Besar DP sebelum PPN (Rp)</span>
                  <RupiahInput name="dpValue" onChange={setDpValue} required value={dpValue} />
                </label>
              )}
            </>
          ) : kind === "final" ? (
            <>
              <label>
                <span className="transaction-invoice-sheet__label">Pengiriman yang ditagih</span>
                <select
                  name="shipmentId"
                  onChange={(event) => setShipmentId(event.target.value)}
                  required
                  value={shipmentId}
                >
                  <option value="">Pilih pengiriman</option>
                  {props.shipments.map((shipment) => (
                    <option key={shipment.id} value={shipment.id}>
                      {shipment.referenceNo}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span className="transaction-invoice-sheet__label">DP terverifikasi yang diterapkan (Rp)</span>
                <RupiahInput name="dpApplied" onChange={setDpApplied} required value={dpApplied} />
              </label>
            </>
          ) : (
            <>
              <div className="transaction-invoice-sheet__static">Seluruh barang yang belum ditagih</div>
              <div className="transaction-invoice-sheet__static">DP terbit dan terbayar dipotong otomatis</div>
            </>
          )}
          <label>
            <span className="transaction-invoice-sheet__label">Jatuh tempo</span>
            <input
              name="dueDate"
              onChange={(event) => setDueDate(event.target.value)}
              required
              type="date"
              value={dueDate}
            />
          </label>
        </div>
        <label className="transaction-invoice-sheet__terms">
          <span className="transaction-invoice-sheet__termslabel">Syarat pembayaran</span>
          <textarea
            maxLength={800}
            minLength={8}
            name="paymentTerms"
            onChange={(event) => setTerms(event.target.value)}
            required
            rows={2}
            value={terms}
          />
        </label>
      </div>
      {kind === "dp" ? (
        <small className="transaction-invoice-note">PPN 12% atas DPP Nilai Lain ditambahkan otomatis di atas DP.</small>
      ) : null}
      {kind !== "final" ? <input name="dpApplied" type="hidden" value="0" /> : null}
      <div className="transaction-invoice-preview" aria-live="polite" data-testid="invoice-preview">
        <strong>Pratinjau {ready ? invoiceKindTitle(preview.kind).toLowerCase() : "invoice"}</strong>
        <p>
          <b>Pelanggan:</b> {props.customerName} · <b>PO:</b> {props.poNumber || "Nomor belum dicantumkan"}
        </p>
        {!props.customerAddress ? (
          <div className="transaction-document-blocker" role="status">
            <span>Alamat penagihan pelanggan belum dilengkapi.</span>
            <CustomerDocumentProfileSheet
              focusField="billingAddress"
              initial={props.customerProfile}
              transactionId={props.transactionId}
            />
          </div>
        ) : null}
        {!props.poNumber ? (
          <p className="transaction-flow-note">
            <span>Nomor PO belum diisi. PDF tetap bisa diterbitkan dan akan menulis “Not specified”.</span>{" "}
            <a href={props.orderHref}>Isi nomor PO</a>
          </p>
        ) : null}
        {typeof preview === "string" ? (
          <p className="transaction-flow-warning">{preview}</p>
        ) : preview ? (
          <>
            <div className="transaction-invoice-preview__sheet">
              <table>
                <thead>
                  <tr>
                    <th scope="col">No</th>
                    <th scope="col">Description</th>
                    <th scope="col">Material</th>
                    <th scope="col">Quantity</th>
                    <th scope="col">Unit</th>
                    <th scope="col">Price</th>
                    <th scope="col">Total Price</th>
                    {showDiscount ? <th scope="col">Discount</th> : null}
                  </tr>
                </thead>
                <tbody>
                  {previewLines.map((line, index) => (
                    <tr key={`${line.lineId}-${index}`}>
                      <td>{index + 1}</td>
                      <td>{line.description}</td>
                      <td>{line.materialName || "-"}</td>
                      <td>{quantity(line.quantity)}</td>
                      <td>{line.unit}</td>
                      <td>{rupiah(line.unitPrice)}</td>
                      <td>{rupiah(line.gross)}</td>
                      {showDiscount ? <td>{rupiah(line.discount)}</td> : null}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <dl>
              {invoiceSummaryRows(preview).map(([label, value, grand]) => (
                <div className={grand ? "transaction-invoice-preview__due" : undefined} key={label}>
                  <dt>{label}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
            {preview.kind === "settlement" && moneyCents(preview.dpUnapplied) > BigInt(0) ? (
              <p className="transaction-flow-warning">
                {rupiah(preview.dpUnapplied)} DP belum dipotong karena pembayarannya belum diverifikasi.
              </p>
            ) : null}
          </>
        ) : (
          <p>Isi besar DP atau pilih pengiriman untuk melihat pratinjau tagihan.</p>
        )}
      </div>
      <label className="transaction-invoice-confirm">
        <input
          checked={taxConfirmed}
          name="taxConfirmed"
          onChange={(event) => setTaxConfirmed(event.target.checked)}
          required
          type="checkbox"
          value="yes"
        />{" "}
        Saya sudah meninjau metode pajak, diskon, data pelanggan, dan jumlah tagihan.
      </label>
      <SubmitButton aria-describedby={readinessId} disabled={!prerequisitesReady || !ready}>
        Terbitkan PDF
      </SubmitButton>
      <div aria-live="polite" id={readinessId}>
        {!props.canGenerate ? (
          <p className="transaction-flow-warning">
            Template Invoice belum aktif. <a href={props.documentSettingsHref}>Buka Dokumen resmi</a>.
          </p>
        ) : !props.customerAddress ? (
          <p className="transaction-flow-warning">Lengkapi alamat penagihan untuk menerbitkan PDF.</p>
        ) : ready ? (
          <p className="transaction-readiness-ready">Semua persyaratan PDF sudah lengkap.</p>
        ) : null}
      </div>
    </form>
  );
}
