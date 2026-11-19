"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { useRouter } from "next/navigation";
import { useState, useTransition, type FormEvent, type ReactNode } from "react";
import { AdminDialogPortalFrame } from "@/components/admin-dialog-portal-frame";
import { useAdminToast } from "@/components/admin-ui";
import { SubmitButton } from "@/components/submit-button";

type Result = { ok: boolean; message: string };

/**
 * A small text button that opens a confirmation dialog with a required reason, so nothing is cancelled by one
 * stray click. It lives in a table cell, so the confirmation is a dialog instead of a card that would stretch
 * the row. The action is called from here and the page is refreshed in place, so the reader keeps their
 * scroll position and sees a toast instead of being sent back to the top. When `blocker` is given the dialog
 * only explains why this cannot be cancelled yet.
 */
export function CancelWithReason({
  action,
  summary,
  title,
  description,
  placeholder,
  confirmLabel,
  blocker,
  children,
}: {
  action: (formData: FormData) => Promise<Result>;
  /** Text of the button in the table. */
  summary: string;
  title: string;
  description: string;
  placeholder: string;
  confirmLabel: string;
  /** Why the cancellation is not possible right now; the dialog then has no form. */
  blocker?: string | null;
  /** Hidden inputs that tell the action what to cancel. */
  children: ReactNode;
}) {
  const router = useRouter();
  const notify = useAdminToast();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setError(null);
    startTransition(async () => {
      try {
        const result = await action(data);
        if (!result.ok) {
          setError(result.message);
          return;
        }
        setOpen(false);
        notify({ title: "Pembatalan tersimpan", message: result.message, tone: "success" });
        router.refresh();
      } catch {
        setError("Pembatalan belum tersimpan. Periksa koneksi lalu coba lagi.");
      }
    });
  }

  return (
    <Dialog.Root
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setError(null);
      }}
      open={open}
    >
      <Dialog.Trigger asChild>
        <button className="cancel-reason__trigger" data-blocked={blocker ? "true" : undefined} type="button">
          {summary}
        </button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <AdminDialogPortalFrame>
          <Dialog.Overlay className="document-viewer-overlay" />
          <Dialog.Content className="cancel-dialog">
            <Dialog.Title className="cancel-dialog__title">{blocker ? `${summary} belum bisa` : title}</Dialog.Title>
            <Dialog.Description className="cancel-dialog__text">{blocker ?? description}</Dialog.Description>
            {blocker ? (
              <div className="cancel-dialog__actions">
                <Dialog.Close className="cancel-dialog__dismiss">Mengerti</Dialog.Close>
              </div>
            ) : (
              <form className="cancel-dialog__form" onSubmit={submit}>
                {children}
                <label>
                  <span>Alasan pembatalan</span>
                  <input maxLength={300} minLength={5} name="reason" placeholder={placeholder} required />
                </label>
                {error ? (
                  <p className="cancel-dialog__error" role="alert">
                    {error}
                  </p>
                ) : null}
                <div className="cancel-dialog__actions">
                  <SubmitButton className="cancel-dialog__confirm" pending={pending}>
                    {pending ? "Menyimpan…" : confirmLabel}
                  </SubmitButton>
                  <Dialog.Close className="cancel-dialog__dismiss">Tidak jadi</Dialog.Close>
                </div>
              </form>
            )}
          </Dialog.Content>
        </AdminDialogPortalFrame>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
