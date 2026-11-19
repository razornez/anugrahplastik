"use client";

import { useFormStatus } from "react-dom";
import type { ButtonHTMLAttributes } from "react";

type SubmitButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type"> & {
  /** For forms that submit with fetch/onSubmit; server-action forms are detected automatically. */
  pending?: boolean;
};

/**
 * A submit button that disables itself and shows a spinner while its form is saving, so a second
 * click cannot send the same data twice. The label keeps its width, so the layout does not jump.
 */
export function SubmitButton({ pending, disabled, children, ...rest }: SubmitButtonProps) {
  const status = useFormStatus();
  const busy = pending ?? status.pending;
  return (
    <button
      {...rest}
      aria-busy={busy || undefined}
      data-busy={busy ? "true" : undefined}
      disabled={disabled || busy}
      type="submit"
    >
      <span className="ap-submit__label">{children}</span>
      {busy ? <span aria-hidden="true" className="ap-submit__spinner" /> : null}
    </button>
  );
}
