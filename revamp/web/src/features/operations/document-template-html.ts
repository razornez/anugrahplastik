import type { DocumentTemplateKind } from "./document-template-shared";

/** Thrown when custom template HTML breaks a safety or contract rule. `message` lists the problems. */
export class TemplateHtmlError extends Error {
  problems: string[];
  constructor(problems: string[]) {
    super(problems.slice(0, 3).join(" "));
    this.name = "TemplateHtmlError";
    this.problems = problems;
  }
}

/** Variables a template must keep, otherwise the PDF would lose its items, its totals or its issuer. */
export const requiredTemplateVariables: Record<DocumentTemplateKind, string[]> = {
  quotation: ["penerbit", "baris_barang", "grand_total", "nomor_penawaran"],
  invoice: ["penerbit", "baris_barang", "ringkasan", "nomor_invoice"],
  delivery: ["penerbit", "baris_barang", "nomor_surat_jalan"],
  handover: ["penerbit", "baris_barang", "nomor_stb"],
};

const maxLength = 200_000;
const forbiddenTags = /<\s*(script|iframe|object|embed|link|base|form|input|button|textarea|select|svg)\b/i;
const variablePattern = /{{{?\s*([a-zA-Z0-9_.]+)\s*}?}}/g;

/** Names of the {{variables}} used in a template; block tags such as {{#if x}} are not variables. */
export function templateVariables(html: string) {
  return [...new Set([...html.matchAll(variablePattern)].map((match) => match[1]))].sort();
}

/**
 * Checks owner-edited template HTML. `allowed` is the set of variables the standard template uses, so the
 * editor cannot invent data the system does not provide. Returns a list of plain-language problems.
 */
export function validateTemplateHtml(kind: DocumentTemplateKind, html: string, allowed: ReadonlySet<string>) {
  const problems: string[] = [];
  if (!html.trim()) return ["Isi HTML kosong."];
  if (html.length > maxLength)
    return [`HTML terlalu panjang (maksimal ${maxLength.toLocaleString("id-ID")} karakter).`];

  const tag = forbiddenTags.exec(html);
  if (tag) problems.push(`Tag <${tag[1].toLowerCase()}> tidak diizinkan di template PDF.`);
  if (/\son[a-z]+\s*=/i.test(html)) problems.push("Atribut kejadian seperti onclick tidak diizinkan.");
  if (/http-equiv/i.test(html)) problems.push("Tag meta http-equiv tidak diizinkan.");
  if (/javascript:/i.test(html)) problems.push("Tautan javascript: tidak diizinkan.");
  if (/(src|href)\s*=\s*["']?\s*(https?:)?\/\//i.test(html) || /url\(\s*["']?\s*(https?:)?\/\//i.test(html))
    problems.push("Gambar atau tautan dari alamat luar tidak diizinkan. Pakai logo bawaan {{logo}}.");
  if (/@import/i.test(html)) problems.push("@import tidak diizinkan.");

  // Only the two protected watermark blocks may use conditions.
  const conditions = [...html.matchAll(/{{#if\s+([^}]*)}}/g)].map((match) => match[1].trim());
  for (const condition of conditions)
    if (condition !== "isDummy" && condition !== "isPreview")
      problems.push(`Kondisi {{#if ${condition}}} tidak dikenal. Hanya isDummy dan isPreview yang boleh.`);
  if (conditions.length !== (html.match(/{{\/if}}/g) ?? []).length)
    problems.push("Jumlah {{#if}} dan {{/if}} tidak sama. Periksa blok peringatan contoh.");
  for (const needed of ["isDummy", "isPreview"])
    if (!conditions.includes(needed))
      problems.push(`Blok peringatan {{#if ${needed}}} dilindungi dan tidak boleh dihapus.`);
  if (/{{\s*[#^>&@!]/.test(html.replace(/{{#if\s+(isDummy|isPreview)}}/g, "")))
    problems.push("Hanya {{variabel}}, {{{variabel}}} dan blok peringatan bawaan yang boleh dipakai.");

  const used = templateVariables(html);
  const unknown = used.filter((name) => !allowed.has(name));
  if (unknown.length)
    problems.push(
      `Variabel tidak dikenal: ${unknown.map((name) => `{{${name}}}`).join(", ")}. Pakai tombol "Sisipkan variabel".`,
    );
  const missing = requiredTemplateVariables[kind].filter((name) => !used.includes(name));
  if (missing.length) problems.push(`Variabel wajib hilang: ${missing.map((name) => `{{${name}}}`).join(", ")}.`);

  const stripped = html
    .replace(variablePattern, "")
    .replace(/{{#if\s+(isDummy|isPreview)}}|{{\/if}}/g, "")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "");
  if (/{{|}}/.test(stripped)) problems.push("Ada tanda {{ atau }} yang belum lengkap.");
  return problems;
}
