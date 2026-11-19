"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { SubmitButton } from "@/components/submit-button";
import { autosaveQuoteDraft, saveQuoteDraft } from "@/features/operations/workflow-actions";
import { calculateQuote, type QuoteLineInput } from "@/features/operations/quote-math";
import { type QuotationLetter } from "@/features/operations/quotation-letter";
import { useTransactionDraft } from "@/components/use-transaction-draft";
import { RupiahInput } from "@/components/rupiah-input";

const blankLine = (): QuoteLineInput => ({
  description: "",
  materialLabel: "",
  mouldingLabel: "",
  quantity: "1",
  unit: "pcs",
  unitPrice: "",
  taxRate: "0",
  taxMethod: "none",
  discountKind: "none",
  discountValue: "0",
});
const rupiah = (value: number) => {
  const [whole, fraction] = value.toFixed(2).split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `Rp ${grouped}${fraction === "00" ? "" : `,${fraction}`}`;
};

function SaveButton() {
  return <SubmitButton>Simpan dan terbitkan PDF</SubmitButton>;
}

export function TransactionQuoteEditor({
  transactionId,
  initialLines,
  initialTargetDate,
  initialLetter,
  attachments,
  canEditDiscount,
}: {
  transactionId: string;
  initialLines: QuoteLineInput[];
  initialTargetDate: string;
  initialLetter: QuotationLetter;
  attachments: Array<{ id: string; name: string; category: string }>;
  canEditDiscount: boolean;
}) {
  const [lines, setLines] = useState<QuoteLineInput[]>(initialLines.length ? initialLines : [blankLine()]);
  const [letter, setLetter] = useState(initialLetter);
  const [targetDate, setTargetDate] = useState(initialTargetDate);
  const initialDraft = useMemo(
    () => ({
      lines: initialLines.length ? initialLines : [blankLine()],
      letter: initialLetter,
      targetDate: initialTargetDate,
    }),
    [initialLetter, initialLines, initialTargetDate],
  );
  const restoreDraft = useCallback((draft: typeof initialDraft) => {
    setLines(draft.lines);
    setLetter(draft.letter);
    setTargetDate(draft.targetDate);
  }, []);
  // What this editor last saved. The server returns numbers in its own format ("1000.000"), so the
  // saved text itself is the baseline for "is there anything unsaved?", not the refreshed props.
  const [savedDraft, setSavedDraft] = useState<typeof initialDraft | null>(null);
  const { restored, discard } = useTransactionDraft({
    key: transactionId + ":quote",
    value: { lines, letter, targetDate },
    initial: savedDraft ?? initialDraft,
    restore: restoreDraft,
  });
  const preview = useMemo(() => {
    try {
      const quote = calculateQuote(lines);
      return {
        gross: Number(quote.gross),
        discount: Number(quote.discount),
        subtotal: Number(quote.subtotal),
        tax: Number(quote.tax),
        total: Number(quote.total),
      };
    } catch {
      // Incomplete inputs still show a useful provisional total while editing.
    }
    const safeNumber = (value: string) => {
      const parsed = Number(value);
      return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
    };
    const gross = lines.reduce((sum, line) => sum + safeNumber(line.quantity) * safeNumber(line.unitPrice), 0);
    return { gross, discount: 0, subtotal: gross, tax: 0, total: gross };
  }, [lines]);

  // Autosave: once the user stops editing, the same save as the button runs quietly in place.
  type SaveStatus = { state: "idle" | "saving" | "saved" | "invalid" | "error"; message: string };
  const formRef = useRef<HTMLFormElement>(null);
  const touched = useRef(false);
  const saving = useRef(false);
  const savedJson = useRef(JSON.stringify(initialDraft));
  const [saveStatus, setSaveStatus] = useState<SaveStatus>({ state: "idle", message: "" });
  const currentJson = JSON.stringify({ lines, letter, targetDate });
  const [saveTick, setSaveTick] = useState(0);

  useEffect(() => {
    // A draft restored from an earlier visit is not saved until the user actually edits something.
    if (!touched.current || currentJson === savedJson.current) return;
    const timer = window.setTimeout(async () => {
      const form = formRef.current;
      if (!form || saving.current) return;
      if (!form.checkValidity()) {
        setSaveStatus({ state: "invalid", message: "Belum disimpan. Lengkapi isian yang wajib." });
        return;
      }
      saving.current = true;
      setSaveStatus({ state: "saving", message: "Menyimpan…" });
      const sent = currentJson;
      if (sent === savedJson.current) {
        saving.current = false;
        return;
      }
      try {
        const result = await autosaveQuoteDraft(new FormData(form));
        if (result.ok) {
          savedJson.current = sent;
          setSavedDraft(JSON.parse(sent) as typeof initialDraft);
          const time = new Intl.DateTimeFormat("id-ID", { hour: "2-digit", minute: "2-digit" }).format(new Date());
          setSaveStatus({ state: "saved", message: `Perubahan disimpan · ${time}` });
        } else setSaveStatus({ state: "error", message: result.message });
      } catch {
        setSaveStatus({ state: "error", message: "Koneksi terputus. Perubahan belum disimpan." });
      } finally {
        saving.current = false;
        // Edits typed while the save was in flight get their own save.
        setSaveTick((tick) => tick + 1);
      }
    }, 1_500);
    return () => window.clearTimeout(timer);
  }, [currentJson, saveTick]);

  function editLine(index: number, key: keyof QuoteLineInput, value: string) {
    setLines((current) => current.map((line, position) => (position === index ? { ...line, [key]: value } : line)));
  }

  return (
    <form
      action={saveQuoteDraft}
      className="transaction-quote-editor"
      data-controlled-draft="true"
      onClickCapture={(event) => {
        if (event.target instanceof HTMLElement && event.target.closest("button[type='button']"))
          touched.current = true;
      }}
      onInput={() => {
        touched.current = true;
      }}
      onKeyDown={(event) => {
        const target = event.target;
        if (!(target instanceof HTMLInputElement) || event.nativeEvent.isComposing) return;
        const cell = target.closest<HTMLElement>("[data-col]");
        const row = target.closest("fieldset.transaction-quote-editor__line");
        const arrow = event.key === "ArrowDown" || event.key === "ArrowUp";
        if (event.key !== "Enter" && !(arrow && row)) return;
        // Enter must never submit by accident (the save button also issues the PDF). In the item table it
        // behaves like a spreadsheet: Enter or Arrow Down goes to the cell below, Shift+Enter or Arrow Up above.
        event.preventDefault();
        if (!cell || !row) return;
        const up = event.key === "ArrowUp" || (event.key === "Enter" && event.shiftKey);
        const sibling = up ? row.previousElementSibling : row.nextElementSibling;
        sibling?.querySelector<HTMLElement>(`[data-col="${cell.dataset.col}"] :is(input, select)`)?.focus();
      }}
      onSubmit={() => {
        // The button saves the same content; a pending autosave must not repeat it.
        savedJson.current = currentJson;
        setSavedDraft({ lines, letter, targetDate });
      }}
      ref={formRef}
    >
      <input name="transactionId" type="hidden" value={transactionId} />
      <input name="lines" type="hidden" value={JSON.stringify(lines)} />
      <input name="letter" type="hidden" value={JSON.stringify(letter)} />
      {restored ? (
        <div className="transaction-draft-restored" role="status">
          <span>Draft belum disimpan dipulihkan.</span>
          <button onClick={discard} type="button">
            Buang draft
          </button>
        </div>
      ) : null}
      <div className="transaction-quote-editor__heading">
        <div>
          <p className="eyebrow">Isi penawaran</p>
          <h3>Barang atau jasa</h3>
          <p>Tulis kebutuhan pelanggan. Harga belum termasuk pajak.</p>
        </div>
        <span
          aria-live="polite"
          className="transaction-autosave transaction-autosave--top"
          data-state={saveStatus.state}
          role="status"
        >
          {saveStatus.message}
        </span>
      </div>
      <div className="transaction-quote-editor__sheet">
        {/* Column titles for the wide, spreadsheet-like layout; phones keep a label on every field. */}
        <div aria-hidden="true" className="transaction-quote-editor__head">
          <span>No</span>
          <span>Barang / jasa</span>
          <span>Material</span>
          <span>Moulding</span>
          <span>Jumlah</span>
          <span>Satuan</span>
          <span>Harga satuan</span>
          <span>Total price</span>
          <span>Diskon</span>
          <span>Nilai diskon</span>
          <span>Metode pajak</span>
          <span />
        </div>
        <div className="transaction-quote-editor__lines">
          {lines.map((line, index) => (
            <fieldset className="transaction-quote-editor__line" key={index}>
              <legend>Item {index + 1}</legend>
              <label className="transaction-quote-editor__description" data-col="2">
                <span className="transaction-quote-editor__label">Barang / jasa</span>
                <input
                  maxLength={500}
                  onChange={(event) => editLine(index, "description", event.target.value)}
                  placeholder="mis. Spacer conduit"
                  required
                  value={line.description}
                />
              </label>
              <label data-col="3">
                <span className="transaction-quote-editor__label">Material</span>
                <input
                  maxLength={160}
                  onChange={(event) => editLine(index, "materialLabel", event.target.value)}
                  placeholder="mis. PP hitam"
                  value={line.materialLabel ?? ""}
                />
              </label>
              <label data-col="4">
                <span className="transaction-quote-editor__label">Moulding</span>
                <input
                  maxLength={160}
                  onChange={(event) => editLine(index, "mouldingLabel", event.target.value)}
                  placeholder="mis. Tersedia"
                  value={line.mouldingLabel ?? ""}
                />
              </label>
              <label data-col="5">
                <span className="transaction-quote-editor__label">Jumlah</span>
                <input
                  inputMode="decimal"
                  onChange={(event) => editLine(index, "quantity", event.target.value)}
                  pattern="[0-9]+([.][0-9]{1,3})?"
                  required
                  value={line.quantity}
                />
              </label>
              <label data-col="6">
                <span className="transaction-quote-editor__label">Satuan</span>
                <input
                  maxLength={16}
                  onChange={(event) => editLine(index, "unit", event.target.value)}
                  required
                  value={line.unit}
                />
              </label>
              <label data-col="7">
                <span className="transaction-quote-editor__label">Harga per satuan (Rp)</span>
                <RupiahInput
                  onChange={(value) => editLine(index, "unitPrice", value)}
                  placeholder="mis. 15000"
                  required
                  value={line.unitPrice}
                />
              </label>
              <div className="transaction-quote-editor__line-total" data-col="8">
                <span className="transaction-quote-editor__label">Total price</span>
                <strong>{rupiah((Number(line.quantity) || 0) * (Number(line.unitPrice) || 0))}</strong>
              </div>
              <label data-col="9">
                <span className="transaction-quote-editor__label">Diskon</span>
                <select
                  disabled={!canEditDiscount}
                  onChange={(event) => editLine(index, "discountKind", event.target.value)}
                  value={line.discountKind ?? "none"}
                >
                  <option value="none">Tanpa diskon</option>
                  <option value="amount">Nominal (Rp)</option>
                  <option value="percent">Persentase (%)</option>
                </select>
              </label>
              {(line.discountKind ?? "none") !== "none" ? (
                <label data-col="10">
                  <span className="transaction-quote-editor__label">
                    {line.discountKind === "percent" ? "Diskon (%)" : "Diskon (Rp)"}
                  </span>
                  {line.discountKind === "amount" ? (
                    <RupiahInput
                      disabled={!canEditDiscount}
                      onChange={(value) => editLine(index, "discountValue", value)}
                      required
                      value={line.discountValue ?? "0"}
                    />
                  ) : (
                    <input
                      disabled={!canEditDiscount}
                      inputMode="decimal"
                      onChange={(event) => editLine(index, "discountValue", event.target.value)}
                      pattern="[0-9]+([.][0-9]{1,2})?"
                      required
                      value={line.discountValue ?? "0"}
                    />
                  )}
                </label>
              ) : null}
              {!canEditDiscount && (line.discountKind ?? "none") !== "none" ? (
                <small className="transaction-quote-editor__note">
                  Perubahan diskon hanya dapat dilakukan administrator.
                </small>
              ) : null}
              <label data-col="11">
                <span className="transaction-quote-editor__label">Metode pajak</span>
                <select
                  onChange={(event) => {
                    const method = event.target.value as QuoteLineInput["taxMethod"];
                    setLines((current) =>
                      current.map((item, position) =>
                        position === index
                          ? { ...item, taxMethod: method, taxRate: method === "none" ? "0" : "12" }
                          : item,
                      ),
                    );
                  }}
                  value={line.taxMethod ?? "legacy"}
                >
                  <option value="none">Tanpa PPN</option>
                  <option value="dpp_11_12">PPN 12% × DPP 11/12</option>
                  <option value="standard">PPN 12% × harga bersih</option>
                  <option disabled value="legacy">
                    Tarif lama, perlu ditinjau
                  </option>
                </select>
              </label>
              {(line.taxMethod ?? "legacy") === "legacy" ? (
                <p className="transaction-quote-editor__legacy">Pilih metode pajak baru sebelum menyimpan perubahan.</p>
              ) : null}
              {lines.length > 1 ? (
                <button
                  aria-label={`Hapus item ${index + 1}`}
                  className="transaction-quote-editor__remove"
                  data-col="12"
                  onClick={() => setLines((current) => current.filter((_, position) => position !== index))}
                  type="button"
                >
                  <svg
                    aria-hidden="true"
                    className="transaction-quote-editor__remove-icon"
                    fill="none"
                    stroke="currentColor"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth="1.8"
                    viewBox="0 0 24 24"
                  >
                    <path d="M4 7h16M10 11v6M14 11v6" />
                    <path d="M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4.5A1.5 1.5 0 0 1 10.5 3h3A1.5 1.5 0 0 1 15 4.5V7" />
                  </svg>
                  <span className="transaction-quote-editor__label">Hapus item</span>
                </button>
              ) : null}
            </fieldset>
          ))}
        </div>
      </div>
      <button
        className="transaction-quote-editor__add"
        disabled={lines.length >= 30}
        onClick={() => setLines((current) => [...current, blankLine()])}
        type="button"
      >
        + Tambah barang / jasa
      </button>
      <fieldset className="transaction-quote-editor__letter">
        <legend>Surat dan syarat</legend>
        <p>Sesuaikan syarat untuk pelanggan. Perubahan masuk ke PDF berikutnya.</p>
        <label>
          Perihal surat
          <input
            maxLength={220}
            onChange={(event) => setLetter((current) => ({ ...current, subject: event.target.value }))}
            required
            value={letter.subject}
          />
        </label>
        <div className="transaction-quote-editor__letter-grid">
          <label>
            PIC pelanggan
            <input
              maxLength={120}
              onChange={(event) => setLetter((current) => ({ ...current, recipientPic: event.target.value }))}
              value={letter.recipientPic}
            />
          </label>
          <label>
            Berlaku sampai
            <input
              onChange={(event) => setLetter((current) => ({ ...current, validUntil: event.target.value }))}
              type="date"
              value={letter.validUntil}
            />
          </label>
        </div>
        <label>
          Alamat penerima surat
          <textarea
            maxLength={700}
            onChange={(event) => setLetter((current) => ({ ...current, recipientAddress: event.target.value }))}
            rows={2}
            value={letter.recipientAddress}
          />
        </label>
        {(
          [
            ["freightTerms", "Ongkos kirim"],
            ["paymentTerms", "Cara pembayaran"],
            ["leadTime", "Waktu pengerjaan"],
            ["notes", "Catatan lain"],
          ] as const
        ).map(([key, label]) => (
          <label key={key}>
            {label}
            <textarea
              maxLength={key === "notes" ? 2500 : 700}
              onChange={(event) => setLetter((current) => ({ ...current, [key]: event.target.value }))}
              rows={2}
              value={letter[key]}
            />
          </label>
        ))}
        <div className="transaction-quote-editor__attachments">
          <strong>Lampiran PDF ini (opsional)</strong>
          {attachments.length ? (
            attachments.map((attachment) => (
              <label key={attachment.id}>
                <input
                  checked={letter.attachmentIds.includes(attachment.id)}
                  onChange={(event) =>
                    setLetter((current) => ({
                      ...current,
                      attachmentIds: event.target.checked
                        ? [...current.attachmentIds, attachment.id]
                        : current.attachmentIds.filter((id) => id !== attachment.id),
                    }))
                  }
                  type="checkbox"
                />
                {attachment.name} · {attachment.category}
              </label>
            ))
          ) : (
            <p>Belum ada lampiran. Unggah foto, drawing, atau spesifikasi di bagian bawah.</p>
          )}
        </div>
      </fieldset>
      <div className="transaction-quote-editor__bottom">
        <label>
          Target pekerjaan
          <input
            name="targetDate"
            onChange={(event) => setTargetDate(event.target.value)}
            type="date"
            value={targetDate}
          />
        </label>
        <dl className="transaction-quote-editor__totals" aria-live="polite">
          <div>
            <dt>Total harga</dt>
            <dd>{rupiah(preview.gross)}</dd>
          </div>
          <div>
            <dt>Diskon</dt>
            <dd>-{rupiah(preview.discount)}</dd>
          </div>
          <div>
            <dt>Nilai barang / jasa</dt>
            <dd>{rupiah(preview.subtotal)}</dd>
          </div>
          <div>
            <dt>Pajak</dt>
            <dd>{rupiah(preview.tax)}</dd>
          </div>
          <div>
            <dt>Total penawaran</dt>
            <dd>{rupiah(preview.total)}</dd>
          </div>
        </dl>
      </div>
      <p className="transaction-quote-editor__hint">
        Perubahan disimpan otomatis saat Anda berhenti mengetik. Tombol di bawah juga menerbitkan PDF penawaran bila
        semua persyaratan lengkap; PDF tidak otomatis dikirim ke pelanggan.
      </p>
      <div className="transaction-quote-editor__save">
        <SaveButton />
      </div>
    </form>
  );
}
