"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { useEffect, useState } from "react";
import { AdminDialogPortalFrame } from "@/components/admin-dialog-portal-frame";

type Props = {
  /** Same-origin URL that serves the file inline (PDF or image). */
  href: string;
  /** What the document is, for example "Surat penawaran · versi 2". */
  title: string;
  /** Number or file name shown under the title. */
  subtitle?: string;
  kind?: "pdf" | "image";
  /** Text next to the eye icon. Leave empty for an icon-only button. */
  label?: string;
  /** Hide the download link, for example when the viewer shows a rendered preview instead of a file. */
  hideDownload?: boolean;
};

/** Eye button that opens the document in a modal, so nobody has to leave the transaction page. */
export function DocumentViewerButton({ href, title, subtitle, kind = "pdf", label, hideDownload }: Props) {
  const [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const name = `Lihat dokumen: ${title}`;

  // Some browsers never fire a load event for a PDF shown in a frame; never leave "Memuat" on top of it.
  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => setLoaded(true), 2500);
    return () => window.clearTimeout(timer);
  }, [open]);

  return (
    <Dialog.Root
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setLoaded(false);
      }}
      open={open}
    >
      <Dialog.Trigger asChild>
        <button
          aria-label={label ? undefined : name}
          className={`transaction-icon-button transaction-icon-button--view${label ? " transaction-icon-button--labelled" : ""}`}
          title={name}
          type="button"
        >
          <svg
            aria-hidden="true"
            fill="none"
            height="20"
            stroke="currentColor"
            strokeWidth="1.8"
            viewBox="0 0 24 24"
            width="20"
          >
            <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" />
            <circle cx="12" cy="12" r="3" />
          </svg>
          {label ? <span>{label}</span> : null}
        </button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <AdminDialogPortalFrame>
          <Dialog.Overlay className="document-viewer-overlay" />
          <Dialog.Content aria-describedby={undefined} className="document-viewer">
            <header>
              <div>
                <Dialog.Title>{title}</Dialog.Title>
                {subtitle ? <p>{subtitle}</p> : null}
              </div>
              {hideDownload ? null : (
                <a download href={href} title="Unduh file">
                  Unduh
                </a>
              )}
              <a href={href} rel="noopener noreferrer" target="_blank" title="Buka di tab baru">
                Tab baru
              </a>
              <Dialog.Close aria-label="Tutup" className="document-viewer__close">
                ×
              </Dialog.Close>
            </header>
            <div className="document-viewer__body" data-loaded={loaded}>
              {!loaded ? (
                <p className="document-viewer__loading" role="status">
                  Memuat dokumen…
                </p>
              ) : null}
              {kind === "image" ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img alt={title} onLoad={() => setLoaded(true)} src={href} />
              ) : (
                <iframe onLoad={() => setLoaded(true)} src={href} title={title} />
              )}
            </div>
            <footer>PDF tidak tampil di perangkat ini? Pakai tombol Tab baru atau Unduh.</footer>
          </Dialog.Content>
        </AdminDialogPortalFrame>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
