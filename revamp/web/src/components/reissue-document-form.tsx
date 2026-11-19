"use client";

import type { ReactNode } from "react";

/**
 * Icon-only "print this PDF again" button, the same size as the eye and email buttons.
 * It asks for a quick confirmation first, because every run creates a new version of the document.
 */
export function ReissueDocumentForm({
  action,
  label,
  children,
}: {
  action: (formData: FormData) => void | Promise<void>;
  label: string;
  children: ReactNode;
}) {
  return (
    <form
      action={action}
      onSubmit={(event) => {
        if (!window.confirm(`${label}?\nIsi dokumen tidak berubah. PDF lama tetap tersimpan sebagai arsip.`))
          event.preventDefault();
      }}
    >
      {children}
      <button
        aria-label={label}
        className="transaction-icon-button transaction-icon-button--reissue"
        title={label}
        type="submit"
      >
        <svg
          aria-hidden="true"
          fill="none"
          height="20"
          stroke="currentColor"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth="1.8"
          viewBox="0 0 24 24"
          width="20"
        >
          <path d="M20 11a8 8 0 1 0-2.3 5.7" />
          <path d="M20 4v7h-7" />
        </svg>
      </button>
    </form>
  );
}
