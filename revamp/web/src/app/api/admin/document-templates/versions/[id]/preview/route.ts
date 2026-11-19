import { z } from "zod";
import { getSession } from "@/lib/auth/session";
import { renderVersionPreview } from "@/features/operations/document-templates";

/** Read-only view of one saved template version, rendered with anonymous sample data. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getSession();
  if (!user || user.role !== "admin") return new Response("Tidak diizinkan.", { status: 403 });
  const id = z
    .string()
    .uuid()
    .safeParse((await params).id);
  if (!id.success) return new Response("Versi tidak valid.", { status: 400 });
  try {
    const html = await renderVersionPreview(id.data);
    if (!html) return new Response("Versi tidak ditemukan.", { status: 404 });
    return new Response(html, {
      headers: {
        "cache-control": "no-store",
        "content-security-policy":
          "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'",
        "content-type": "text/html; charset=utf-8",
        "x-content-type-options": "nosniff",
      },
    });
  } catch {
    return new Response("Versi ini belum dapat ditampilkan.", { status: 422 });
  }
}
