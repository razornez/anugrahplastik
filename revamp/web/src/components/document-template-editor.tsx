"use client";

import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { useFormStatus } from "react-dom";
import Link from "next/link";
import { DocumentTemplateCodeEditor } from "@/components/document-template-code-editor";
import { DocumentTemplateVisualEditor } from "@/components/document-template-visual-editor";
import { DocumentViewerButton } from "@/components/document-viewer-button";
import {
  restoreDocumentTemplate,
  saveDocumentTemplate,
  saveDocumentTemplateHtml,
} from "@/features/operations/document-settings-actions";
import { documentTemplateLabels, type DocumentTemplateKind } from "@/features/operations/document-template-shared";
import { documentLabelCatalog } from "@/features/operations/document-labels";

type Field = { name: string; label: string; kind?: "number" | "textarea"; hint?: string };

const fields: Record<DocumentTemplateKind, Field[]> = {
  quotation: [
    { name: "title", label: "Judul dokumen" },
    { name: "opening", label: "Teks pembuka", kind: "textarea" },
    { name: "validityDays", label: "Masa berlaku default (hari)", kind: "number" },
    { name: "freight", label: "Ongkos kirim", kind: "textarea" },
    { name: "payment", label: "Cara pembayaran", kind: "textarea" },
    { name: "leadTime", label: "Waktu pengerjaan", kind: "textarea" },
    { name: "notes", label: "Catatan default", kind: "textarea" },
    { name: "closing", label: "Kalimat penutup (di atas tanda tangan)", kind: "textarea" },
    { name: "signatureLabel", label: "Label tanda tangan" },
    { name: "footer", label: "Footer", kind: "textarea" },
  ],
  invoice: [
    { name: "title", label: "Judul dokumen" },
    { name: "opening", label: "Teks pembuka", kind: "textarea" },
    { name: "paymentTerms", label: "Syarat pembayaran", kind: "textarea" },
    { name: "footerNote", label: "Catatan footer", kind: "textarea" },
    { name: "signatureLabel", label: "Label tanda tangan" },
    { name: "footer", label: "Footer", kind: "textarea" },
  ],
  delivery: [
    { name: "title", label: "Judul dokumen" },
    { name: "opening", label: "Teks pembuka", kind: "textarea" },
    { name: "receiptInstruction", label: "Instruksi penerimaan", kind: "textarea" },
    { name: "notes", label: "Catatan default", kind: "textarea" },
    { name: "signatureLabel", label: "Label tanda tangan" },
    { name: "footer", label: "Footer", kind: "textarea" },
  ],
  handover: [
    { name: "title", label: "Judul dokumen" },
    { name: "opening", label: "Teks pembuka", kind: "textarea" },
    { name: "acceptanceStatement", label: "Pernyataan penerimaan", kind: "textarea" },
    { name: "conditionNotes", label: "Catatan kondisi default", kind: "textarea" },
    { name: "signatureLabel", label: "Label tanda tangan" },
    { name: "footer", label: "Footer", kind: "textarea" },
  ],
};

type Version = {
  id: string;
  version: number;
  status: string;
  htmlCustom: boolean;
  createdAt: Date;
  activatedAt: Date | null;
};
type Variable = { name: string; raw: boolean };

function PendingButton({ idle, pendingLabel }: { idle: string; pendingLabel: string }) {
  const { pending } = useFormStatus();
  return (
    <button aria-busy={pending} disabled={pending} type="submit">
      {pending ? pendingLabel : idle}
    </button>
  );
}

export function DocumentTemplateEditor({
  kind,
  initial,
  activeVersion,
  versions,
  error,
  initialHtml,
  standardHtml,
  customActive,
  variables,
  startMode,
}: {
  kind: DocumentTemplateKind;
  initial: Record<string, string | number>;
  activeVersion?: number;
  versions: Version[];
  error?: string | null;
  /** Active HTML: hand-written when the active version is custom, otherwise the standard template. */
  initialHtml: string;
  /** The standard template, to start over from; null when it is the same as initialHtml. */
  standardHtml: string | null;
  customActive: boolean;
  variables: Variable[];
  startMode: "basic" | "html";
}) {
  const [values, setValues] = useState(initial);
  const [preview, setPreview] = useState<"desktop" | "mobile">("desktop");
  const [previewHtml, setPreviewHtml] = useState("");
  const [previewError, setPreviewError] = useState("");
  // basic: wording fields. visual: drag and drop page editor. html: the raw code of the same document.
  const [mode, setMode] = useState<"basic" | "visual" | "html">(startMode === "html" ? "visual" : "basic");
  // Changing the key reloads the visual editor from the current HTML (after code edits or a reset).
  const [visualKey, setVisualKey] = useState(0);
  const [htmlText, setHtmlText] = useState(initialHtml);
  // The code editor fills this with a function that types at its cursor.
  const insertRef = useRef<((text: string) => void) | null>(null);
  // Width of the form relative to the preview, as a share of the two columns (0.25 to 0.75), kept per browser.
  const layoutRef = useRef<HTMLDivElement>(null);
  const [split, setSplit] = useState(() => {
    if (typeof window === "undefined") return 0.55;
    try {
      const saved = Number(window.localStorage.getItem("template-editor-split"));
      return saved >= 0.25 && saved <= 0.75 ? saved : 0.55;
    } catch {
      return 0.55; // Storage can be blocked; the default width is fine.
    }
  });
  function changeSplit(next: number, remember = true) {
    const value = Math.min(0.75, Math.max(0.25, next));
    setSplit(value);
    if (!remember) return;
    try {
      window.localStorage.setItem("template-editor-split", String(value));
    } catch {
      // Not remembering the width is harmless.
    }
  }
  function dragSplit(event: ReactPointerEvent<HTMLDivElement>) {
    const layout = layoutRef.current;
    if (!layout || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const rect = layout.getBoundingClientRect();
    changeSplit((event.clientX - rect.left) / rect.width, false);
  }

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const response = await fetch("/api/admin/document-templates/preview", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ kind, config: values, html: mode !== "basic" ? htmlText : undefined }),
          cache: "no-store",
          signal: controller.signal,
        });
        if (!response.ok) {
          const payload = (await response.json().catch(() => null)) as { message?: string } | null;
          throw new Error(payload?.message ?? "Pratinjau belum dapat dibuat.");
        }
        setPreviewHtml(await response.text());
        setPreviewError("");
      } catch (previewFailure) {
        if (previewFailure instanceof DOMException && previewFailure.name === "AbortError") return;
        setPreviewError(previewFailure instanceof Error ? previewFailure.message : "Pratinjau belum dapat dibuat.");
      }
    }, 320);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [kind, values, mode, htmlText]);
  return (
    <div
      className="document-template-editor-layout"
      ref={layoutRef}
      suppressHydrationWarning
      style={{ "--template-split": `${split}fr`, "--template-rest": `${1 - split}fr` } as CSSProperties}
    >
      <div className="document-template-editor-left">
        <div aria-label="Cara mengedit template" className="document-template-modes" role="tablist">
          <button aria-selected={mode === "basic"} onClick={() => setMode("basic")} role="tab" type="button">
            Pengaturan dasar
          </button>
          <button
            aria-selected={mode === "visual"}
            onClick={() => {
              if (mode === "html") setVisualKey((key) => key + 1);
              // The page editor needs room, so give it most of the width until the divider is moved again.
              if (mode === "basic") changeSplit(Math.max(split, 0.7), false);
              setMode("visual");
            }}
            role="tab"
            type="button"
          >
            Editor visual
          </button>
          <button aria-selected={mode === "html"} onClick={() => setMode("html")} role="tab" type="button">
            Kode HTML
          </button>
        </div>
        {mode !== "basic" ? (
          <form action={saveDocumentTemplateHtml} className="document-template-editor-form document-template-html-form">
            <input name="kind" type="hidden" value={kind} />
            <header>
              <div>
                <span>{mode === "visual" ? "EDITOR VISUAL" : "KODE HTML"}</span>
                <h2>{documentTemplateLabels[kind]}</h2>
                <p>
                  {customActive
                    ? "Versi aktif memakai HTML buatan sendiri."
                    : mode === "visual"
                      ? "Edit halaman seperti di atas kertas."
                      : "Kode HTML dengan warna sintaks. Ketik {{ untuk memilih variabel."}
                </p>
              </div>
            </header>
            <div className="document-template-html-tools">
              {mode === "html" ? (
                <select
                  aria-label="Sisipkan variabel"
                  onChange={(event) => {
                    const picked = variables.find((item) => item.name === event.target.value);
                    if (picked) insertRef.current?.(picked.raw ? `{{{${picked.name}}}}` : `{{${picked.name}}}`);
                    event.target.value = "";
                  }}
                  defaultValue=""
                >
                  <option value="">Sisipkan variabel…</option>
                  {variables.map((item) => (
                    <option key={item.name} value={item.name}>
                      {item.name}
                    </option>
                  ))}
                </select>
              ) : null}
              <button
                onClick={() => {
                  if (
                    window.confirm("Kembalikan isi editor ke template standar? Perubahan yang belum disimpan hilang.")
                  ) {
                    setHtmlText(standardHtml ?? initialHtml);
                    setVisualKey((key) => key + 1);
                  }
                }}
                type="button"
              >
                Mulai dari template standar
              </button>
              <span>
                {htmlText.split("\n").length} baris · {htmlText.length.toLocaleString("id-ID")} karakter
              </span>
            </div>
            {mode === "visual" ? (
              <>
                <input name="html" type="hidden" value={htmlText} />
                <DocumentTemplateVisualEditor
                  html={htmlText}
                  key={visualKey}
                  onChange={setHtmlText}
                  variables={variables}
                />
              </>
            ) : (
              <>
                <input name="html" type="hidden" value={htmlText} />
                <DocumentTemplateCodeEditor
                  insertRef={insertRef}
                  onChange={setHtmlText}
                  value={htmlText}
                  variables={variables}
                />
              </>
            )}
            <p className="document-template-html-help">
              Variabel ditulis <code>{"{{nama}}"}</code> (teks) atau <code>{"{{{nama}}}"}</code> (HTML siap pakai). Blok
              peringatan contoh dan variabel wajib (barang, total, nomor) dilindungi, dan skrip serta gambar dari luar
              tidak diizinkan. Setiap simpan membuat versi baru, jadi versi lama selalu bisa dipulihkan.
            </p>
            <div className="document-template-savebar">
              {error ? (
                <p className="integration-error" role="alert">
                  {error}
                </p>
              ) : null}
              <span>Simpan membuat versi baru dan mengaktifkannya setelah pemeriksaan berhasil.</span>
              <PendingButton idle="Simpan HTML dan aktifkan" pendingLabel="Memeriksa PDF…" />
            </div>
          </form>
        ) : (
          <form action={saveDocumentTemplate} className="document-template-editor-form">
            <input name="kind" type="hidden" value={kind} />
            <header>
              <div>
                <span>DOKUMEN PDF</span>
                <h2>{documentTemplateLabels[kind]}</h2>
                <p>{activeVersion ? `Versi ${activeVersion} aktif` : "Belum memiliki versi aktif"}</p>
              </div>
              <Link href="/admin/settings/documents#identity">Edit identitas penerbit</Link>
            </header>
            {customActive ? (
              <div className="integration-error" role="status">
                Versi aktif memakai HTML buatan sendiri. Menyimpan dari tab ini akan kembali ke template standar.
              </div>
            ) : null}
            <div className="document-template-locked-note">
              <strong>Struktur dokumen dilindungi</strong>
              <span>Tabel, perhitungan, nomor, watermark, dan variabel sistem tidak dapat diubah.</span>
            </div>
            <div className="document-template-fields">
              {fields[kind].map((field) => (
                <label key={field.name}>
                  {field.label}
                  {field.kind === "textarea" ? (
                    <textarea
                      name={field.name}
                      onChange={(event) => setValues((current) => ({ ...current, [field.name]: event.target.value }))}
                      required={!field.name.toLowerCase().includes("note") && field.name !== "closing"}
                      rows={2}
                      value={String(values[field.name] ?? "")}
                    />
                  ) : (
                    <input
                      max={field.kind === "number" ? 365 : undefined}
                      min={field.kind === "number" ? 1 : undefined}
                      name={field.name}
                      onChange={(event) => setValues((current) => ({ ...current, [field.name]: event.target.value }))}
                      required
                      type={field.kind === "number" ? "number" : "text"}
                      value={String(values[field.name] ?? "")}
                    />
                  )}
                </label>
              ))}
            </div>
            <details className="document-template-labels">
              <summary>Semua label dan teks tetap di dokumen ({documentLabelCatalog[kind].length})</summary>
              <p>
                Setiap tulisan tetap di PDF ini bisa diubah. Kosongkan sebuah isian untuk kembali ke teks bawaan. Teks
                seperti {"{n}"} atau {"{total}"} diisi otomatis, jadi biarkan tanda kurung itu apa adanya.
              </p>
              {[...new Set(documentLabelCatalog[kind].map((item) => item.group))].map((group) => (
                <fieldset key={group}>
                  <legend>{group}</legend>
                  {documentLabelCatalog[kind]
                    .filter((item) => item.group === group)
                    .map((item) => (
                      <label key={item.key}>
                        {item.hint}
                        {item.text.length > 70 ? (
                          <textarea
                            name={item.key}
                            onChange={(event) =>
                              setValues((current) => ({ ...current, [item.key]: event.target.value }))
                            }
                            placeholder={item.text}
                            rows={2}
                            value={String(values[item.key] ?? item.text)}
                          />
                        ) : (
                          <input
                            name={item.key}
                            onChange={(event) =>
                              setValues((current) => ({ ...current, [item.key]: event.target.value }))
                            }
                            placeholder={item.text}
                            type="text"
                            value={String(values[item.key] ?? item.text)}
                          />
                        )}
                      </label>
                    ))}
                </fieldset>
              ))}
            </details>
            <div className="document-template-savebar">
              {error ? (
                <p className="integration-error" role="alert">
                  {error}
                </p>
              ) : null}
              <span>Simpan akan membuat versi baru dan mengaktifkannya setelah smoke render berhasil.</span>
              <PendingButton idle="Simpan dan aktifkan" pendingLabel="Memeriksa PDF…" />
            </div>
          </form>
        )}
      </div>

      <div
        aria-label="Ubah lebar formulir dan pratinjau"
        aria-orientation="vertical"
        aria-valuemax={75}
        aria-valuemin={25}
        aria-valuenow={Math.round(split * 100)}
        className="document-template-splitter"
        onDoubleClick={() => changeSplit(0.55)}
        onKeyDown={(event) => {
          if (event.key === "ArrowLeft") changeSplit(split - 0.03);
          else if (event.key === "ArrowRight") changeSplit(split + 0.03);
          else if (event.key === "Home") changeSplit(0.55);
          else return;
          event.preventDefault();
        }}
        onLostPointerCapture={() => changeSplit(split)}
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          event.preventDefault();
        }}
        onPointerMove={dragSplit}
        role="separator"
        tabIndex={0}
        title="Geser untuk mengubah lebar. Klik dua kali untuk mengembalikan."
      />
      <aside className="document-template-preview-column">
        <header>
          <div>
            <strong>Pratinjau</strong>
            <span>Data anonim · hanya preview</span>
          </div>
          <div className="document-preview-switch" role="group" aria-label="Ukuran pratinjau">
            <button aria-pressed={preview === "desktop"} onClick={() => setPreview("desktop")} type="button">
              Desktop
            </button>
            <button aria-pressed={preview === "mobile"} onClick={() => setPreview("mobile")} type="button">
              Mobile
            </button>
          </div>
        </header>
        <div className="document-template-preview-frame" data-size={preview}>
          {previewError ? (
            <p className="integration-error" role="alert">
              {previewError}
            </p>
          ) : previewHtml ? (
            <iframe sandbox="" srcDoc={previewHtml} title={`Pratinjau ${documentTemplateLabels[kind]}`} />
          ) : (
            <p className="document-template-preview-loading" role="status">
              Menyiapkan pratinjau PDF…
            </p>
          )}
        </div>
        {versions.length ? (
          <details className="document-template-history">
            <summary>Riwayat versi ({versions.length})</summary>
            <div>
              {versions.map((version) => (
                <div key={version.id}>
                  <span>
                    Versi {version.version}
                    <small>
                      {version.status === "active" ? "Aktif" : version.status === "failed" ? "Gagal" : "Riwayat"}
                      {version.htmlCustom ? " · HTML kustom" : ""}
                    </small>
                  </span>
                  {version.status !== "failed" ? (
                    <DocumentViewerButton
                      hideDownload
                      href={`/api/admin/document-templates/versions/${version.id}/preview`}
                      subtitle={`${documentTemplateLabels[kind]} · data contoh anonim`}
                      title={`Versi ${version.version}`}
                    />
                  ) : null}
                  {version.version !== activeVersion && version.status !== "failed" ? (
                    <form action={restoreDocumentTemplate}>
                      <input name="versionId" type="hidden" value={version.id} />
                      <PendingButton idle="Pulihkan" pendingLabel="Memulihkan…" />
                    </form>
                  ) : null}
                </div>
              ))}
            </div>
          </details>
        ) : null}
      </aside>
    </div>
  );
}
