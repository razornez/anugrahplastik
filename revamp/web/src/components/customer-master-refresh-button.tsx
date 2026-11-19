"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useAdminToast } from "@/components/admin-ui";
import { refreshCustomerFromMaster } from "@/features/operations/customer-document-actions";

export function CustomerMasterRefreshButton({ transactionId }: { transactionId: string }) {
  const router = useRouter();
  const notify = useAdminToast();
  const [pending, setPending] = useState(false);

  async function refresh() {
    setPending(true);
    try {
      const result = await refreshCustomerFromMaster(transactionId);
      notify({
        title: result.ok ? "Alamat diperbarui" : "Alamat belum diperbarui",
        message: result.message,
        tone: result.ok ? "success" : "error",
      });
      if (result.ok) router.refresh();
    } catch {
      notify({ title: "Koneksi terputus", message: "Data belum diperbarui; coba lagi.", tone: "error" });
    } finally {
      setPending(false);
    }
  }

  return (
    <button
      aria-busy={pending}
      className="transaction-requirement-action"
      disabled={pending}
      onClick={() => void refresh()}
      title="Ambil ulang nama, kontak, dan alamat terbaru dari Master Pelanggan"
      type="button"
    >
      {pending ? "Memperbarui…" : "Refresh alamat dari master"}
    </button>
  );
}
