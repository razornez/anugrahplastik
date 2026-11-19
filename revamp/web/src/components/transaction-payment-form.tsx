"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, type FormEvent } from "react";
import { RupiahInput } from "@/components/rupiah-input";
import { SubmitButton } from "@/components/submit-button";
import { formatRupiahInput } from "@/lib/rupiah-format";
import { recordTransactionPayment } from "@/features/operations/actions";

/** "1234.5" to cents, or null when the text is not a plain amount. */
function toCents(value: string) {
  if (!/^\d+(?:\.\d{1,2})?$/.test(value)) return null;
  const [whole, fraction = ""] = value.split(".");
  return BigInt(whole) * BigInt(100) + BigInt(fraction.padEnd(2, "0"));
}

/**
 * One form for a customer payment: the amount, an optional transfer proof (PDF or photo) and a note.
 * The file is stored first, then the payment is recorded with that proof attached, so nobody has to
 * upload in one place and pick the file again in another.
 */
export function TransactionPaymentForm({
  transactionId,
  outstanding,
  suggestion,
  autoConfirm = false,
}: {
  transactionId: string;
  /** What is still unpaid on the issued invoices; a larger amount gets a heads-up. Null when nothing is invoiced. */
  outstanding?: string | null;
  /** Administrators' entries are confirmed immediately; the message says so. */
  autoConfirm?: boolean;
  /** Amount of the newest unpaid invoice; it is filled in for the admin, who can still change it. */
  suggestion?: { amount: string; invoiceNo: string } | null;
}) {
  const router = useRouter();
  const fileRef = useRef<HTMLInputElement>(null);
  const [amount, setAmount] = useState(suggestion?.amount ?? "");
  // When the page refreshes with a different suggestion (after a payment was recorded), follow it.
  const [seenSuggestion, setSeenSuggestion] = useState(suggestion?.amount ?? "");
  if ((suggestion?.amount ?? "") !== seenSuggestion) {
    setSeenSuggestion(suggestion?.amount ?? "");
    setAmount(suggestion?.amount ?? "");
  }
  const owed = outstanding ? toCents(outstanding) : null;
  const typed = toCents(amount);
  const excess =
    owed !== null && typed !== null && typed > owed
      ? `${(typed - owed) / BigInt(100)}${(typed - owed) % BigInt(100) ? `.${String((typed - owed) % BigInt(100)).padStart(2, "0")}` : ""}`
      : null;
  const [reference, setReference] = useState("");
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  // One key per payment, so a double click or a retry after a lost connection cannot record it twice.
  const [operationKey, setOperationKey] = useState(() => crypto.randomUUID());
  // A proof that is already stored is reused when only the payment step has to be repeated.
  const storedProof = useRef<string | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setMessage(null);
    try {
      const file = fileRef.current?.files?.[0];
      if (file && !storedProof.current) {
        const upload = new FormData();
        upload.set("type", "payment_proof");
        upload.set("file", file);
        if (reference) upload.set("documentNo", reference.slice(0, 100));
        const response = await fetch(`/api/admin/transactions/${transactionId}/documents`, {
          method: "POST",
          body: upload,
          cache: "no-store",
        });
        const result = (await response.json().catch(() => ({}))) as { id?: string; error?: string };
        if (!response.ok || !result.id) {
          setMessage({ ok: false, text: result.error ?? "Bukti transfer belum tersimpan. Periksa berkasnya." });
          return;
        }
        storedProof.current = result.id;
      }
      const payment = new FormData();
      payment.set("transactionId", transactionId);
      payment.set("operationKey", operationKey);
      payment.set("amount", amount);
      if (reference) payment.set("reference", reference);
      const proofId = storedProof.current;
      if (proofId) payment.set("proofDocumentId", proofId);
      try {
        await recordTransactionPayment(payment);
      } catch {
        setMessage({
          ok: false,
          text: storedProof.current
            ? "Bukti sudah tersimpan, tetapi pembayaran belum tercatat. Tekan Catat pembayaran sekali lagi."
            : "Pembayaran belum tercatat. Periksa jumlahnya, lalu coba lagi.",
        });
        return;
      }
      setAmount(suggestion?.amount ?? "");
      setReference("");
      if (fileRef.current) fileRef.current.value = "";
      storedProof.current = null;
      setOperationKey(crypto.randomUUID());
      setMessage({
        ok: true,
        text: autoConfirm
          ? "Pembayaran dicatat dan langsung terkonfirmasi."
          : "Pembayaran dicatat. Administrator akan memeriksanya sebelum dihitung sebagai uang diterima.",
      });
      router.refresh();
    } catch {
      setMessage({ ok: false, text: "Koneksi terputus. Periksa daftar pembayaran sebelum mengulang." });
    } finally {
      setPending(false);
    }
  }

  return (
    <form className="transaction-flow-form transaction-payment-form" onSubmit={submit}>
      <label>
        Jumlah yang dikonfirmasi (Rp)
        <RupiahInput onChange={setAmount} placeholder="Rp 0" required value={amount} />
        {suggestion && amount === suggestion.amount ? (
          <small className="transaction-payment-form__hint">
            Terisi otomatis dari invoice {suggestion.invoiceNo}. Boleh diubah.
          </small>
        ) : null}
      </label>
      <label>
        Nomor transfer atau catatan
        <input
          maxLength={100}
          onChange={(event) => setReference(event.target.value)}
          placeholder="Contoh: TRF-123 (boleh kosong)"
          value={reference}
        />
      </label>
      <label className="transaction-payment-form__file">
        Bukti transfer (PDF atau foto, boleh kosong)
        <input accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png" ref={fileRef} type="file" />
      </label>
      {excess ? (
        <p className="transaction-flow-note" role="status">
          Jumlah ini melebihi sisa tagihan sebesar {formatRupiahInput(excess)}. Pastikan bukti transfer sesuai sebelum
          dicatat.
        </p>
      ) : null}
      <SubmitButton pending={pending}>
        {pending ? "Menyimpan…" : autoConfirm ? "Catat dan konfirmasi pembayaran" : "Catat pembayaran"}
      </SubmitButton>
      {message ? (
        <p
          aria-live="polite"
          className={message.ok ? "transaction-payment-form__ok" : "integration-error"}
          role="status"
        >
          {message.text}
        </p>
      ) : null}
    </form>
  );
}
