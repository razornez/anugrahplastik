import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { getDatabase } from "@/lib/database/client";
import {
  documentTemplateCatalogs,
  documentTemplateVersions,
  emailTemplates,
  emailTemplateVersions,
} from "@/lib/database/schema";
import { localQaRendererEnabled, type DocGenTemplateKind } from "./docgen-policy";
import { documentTemplateKinds, documentTemplateLabels, type DocumentTemplateKind } from "./document-template-shared";
import { defaultLabels, documentLabelCatalog, resolveLabels } from "./document-labels";
import { TemplateHtmlError, templateVariables, validateTemplateHtml } from "./document-template-html";

export { TemplateHtmlError } from "./document-template-html";
import { defaultEmailShellConfig, parseEmailShellConfig } from "@/features/integrations/email-template-shell";

export { documentTemplateKinds, documentTemplateLabels, type DocumentTemplateKind } from "./document-template-shared";

const common = {
  title: z.string().trim().min(3).max(90),
  opening: z.string().trim().max(600),
  footer: z.string().trim().min(3).max(700),
  signatureLabel: z.string().trim().min(2).max(80),
};

/** One optional text field per fixed label; a blank value falls back to the default wording. */
function labelFields(kind: DocumentTemplateKind) {
  return Object.fromEntries(
    documentLabelCatalog[kind].map((item) => [
      item.key,
      z
        .string()
        .trim()
        .max(300)
        .optional()
        .transform((value) => value || item.text)
        .refine((value) => !/{{|}}/.test(value), "Teks tidak boleh memuat tanda kurung kurawal ganda."),
    ]),
  ) as unknown as Record<never, never>;
}

const defaultQuotationClosing = "We hope to work with you. Thank you for your attention and the opportunity.";

export const documentTemplateSchemas = {
  quotation: z.object({
    ...common,
    validityDays: z.coerce.number().int().min(1).max(365),
    freight: z.string().trim().min(2).max(500),
    payment: z.string().trim().min(2).max(700),
    leadTime: z.string().trim().min(2).max(700),
    notes: z.string().trim().max(1000),
    // Older saved versions have no closing sentence, so they fall back to the standard English one.
    closing: z.string().trim().max(600).default(defaultQuotationClosing),
    ...labelFields("quotation"),
  }),
  invoice: z.object({
    ...common,
    paymentTerms: z.string().trim().min(2).max(700),
    footerNote: z.string().trim().max(700),
    ...labelFields("invoice"),
  }),
  delivery: z.object({
    ...common,
    receiptInstruction: z.string().trim().min(2).max(700),
    notes: z.string().trim().max(1000),
    ...labelFields("delivery"),
  }),
  handover: z.object({
    ...common,
    acceptanceStatement: z.string().trim().min(2).max(700),
    conditionNotes: z.string().trim().max(1000),
    ...labelFields("handover"),
  }),
} satisfies Record<DocumentTemplateKind, z.ZodType<Record<string, unknown>>>;

export type DocumentTemplateConfig = z.infer<(typeof documentTemplateSchemas)[DocumentTemplateKind]>;

export const defaultDocumentTemplateConfigs: Record<DocumentTemplateKind, Record<string, string | number>> = {
  quotation: {
    title: "QUOTATION",
    opening: "Dear Sir/Madam, please find our quotation for your requirements.",
    footer: "This document is issued electronically by Anugrah Plastik.",
    signatureLabel: "Yours sincerely,",
    validityDays: 7,
    freight: "To be agreed separately.",
    payment: "Down payment 50%; remaining 50% after the goods are received.",
    leadTime: "Work starts after the PO and down payment are received.",
    notes: "Attached drawings and specifications form part of this quotation.",
    closing: defaultQuotationClosing,
    ...defaultLabels("quotation"),
  },
  invoice: {
    title: "INVOICE",
    opening: "Below are the billing details for the agreed work.",
    footer: "Please quote the invoice number when confirming payment.",
    signatureLabel: "Yours sincerely,",
    paymentTerms: "Payment is due by the due date.",
    footerNote: "Confirm payment through the official Anugrah Plastik contacts.",
    ...defaultLabels("invoice"),
  },
  delivery: {
    title: "DELIVERY NOTE",
    opening: "Please check the goods and packaging on receipt.",
    footer: "A printed name is not a signature or proof of receipt. Receipt is recorded through the handover receipt.",
    signatureLabel: "Receiver",
    receiptInstruction: "Check the quantity and condition of the goods before signing the receipt.",
    notes: "Report any discrepancy or damage to the transaction PIC.",
    ...defaultLabels("delivery"),
  },
  handover: {
    title: "GOODS HANDOVER RECEIPT",
    opening: "This document records the handover and receipt of goods.",
    footer: "A printed name is not a signature. Upload the signed copy as proof of receipt.",
    signatureLabel: "Receiver",
    acceptanceStatement: "The goods have been checked against the quantity and condition listed.",
    conditionNotes: "Record any discrepancy, damage, or required follow-up.",
    ...defaultLabels("handover"),
  },
};

const sourceFiles: Record<DocumentTemplateKind, string> = {
  quotation: "penawaran-docgen.html",
  invoice: "invoice-resmi-docgen.html",
  delivery: "surat-jalan-docgen.html",
  handover: "bast-docgen.html",
};

const docGenKinds: Record<DocumentTemplateKind, DocGenTemplateKind> = {
  quotation: "QUOTATION",
  invoice: "INVOICE",
  delivery: "DELIVERY",
  handover: "BAST",
};

function escapeHtml(value: unknown) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function placeholderContract(html: string) {
  return [...new Set([...html.matchAll(/{{{?\s*([a-zA-Z0-9_.]+)\s*}?}}/g)].map((match) => match[1]))].sort();
}

/** The saved version's own HTML when it was written by hand; standard versions are compiled from the file. */
export function customHtmlOf(version: { htmlCustom: boolean; htmlSource: string | null } | null | undefined) {
  return version?.htmlCustom && version.htmlSource ? version.htmlSource : undefined;
}

export async function compileDocumentTemplate(kind: DocumentTemplateKind, input: unknown, customHtml?: string | null) {
  const config = documentTemplateSchemas[kind].parse(input) as Record<string, string | number>;
  const database = getDatabase();
  const [layout] = database
    ? await database
        .select({ shellConfig: emailTemplateVersions.shellConfig })
        .from(emailTemplates)
        .innerJoin(emailTemplateVersions, eq(emailTemplateVersions.templateId, emailTemplates.id))
        .where(and(eq(emailTemplates.templateKey, "layout"), eq(emailTemplates.isArchived, false)))
        .orderBy(desc(emailTemplateVersions.version))
        .limit(1)
    : [];
  const sharedShell = parseEmailShellConfig(layout?.shellConfig ?? defaultEmailShellConfig);
  const original = await readFile(resolve(process.cwd(), "docs/templates", sourceFiles[kind]), "utf8");
  if (customHtml) {
    // Hand-written HTML replaces the standard template as a whole, so it is checked against the same rules.
    const problems = validateTemplateHtml(kind, customHtml, new Set(templateVariables(original)));
    if (problems.length) throw new TemplateHtmlError(problems);
    return { config, html: customHtml, checksum: createHash("sha256").update(customHtml).digest("hex") };
  }
  const originalFooter = original.match(/<footer>([\s\S]*?)<\/footer>/)?.[1].trim() ?? "";
  const opening = `<p class="document-template-opening">${escapeHtml(config.opening)}</p>`;
  const accents = { blue: "#0b5fbe", sky: "#087ea4", gold: "#9a6700" } as const;
  const accent = accents[sharedShell.accent];
  const sharedCss =
    ".document-template-opening{margin:0 0 14px;line-height:1.55}" +
    "@media screen{body{padding:24mm!important}}" +
    "header{background:#102b49!important;border-bottom:4px solid " +
    accent +
    "!important;border-radius:10px 10px 0 0;color:#fff!important;padding:18px 20px!important;min-height:76px}" +
    "header .brand{align-items:center!important;gap:14px!important}" +
    "header .brand img{display:block!important;width:52px!important;height:52px!important;max-height:52px!important;object-fit:contain!important}" +
    "header .brand strong,header .brand-name{color:#fff!important;font-size:15px!important;letter-spacing:.02em!important}" +
    "header .brand small,header .brand-meta{color:#c9d9ea!important;font-size:8px!important;letter-spacing:.08em!important}" +
    "header .document-title,header .document-number,header .doc-title h1,header .doc-title p{color:#fff!important}" +
    "footer{border-top-color:" +
    accent +
    "!important}" +
    ".document-title,.doc-title h1,.title h1,.title strong{color:" +
    accent +
    "!important}";
  let compiled = original.replace("</style>", sharedCss + "</style>");
  compiled = compiled.replace(
    /Specialist in plastic injection, spare parts, rubber, metal, and more/g,
    escapeHtml(sharedShell.tagline),
  );
  const titles: Record<DocumentTemplateKind, RegExp> = {
    quotation: /<div class="letter-title">[\s\S]*?<\/div>/,
    invoice: /<h1>[\s\S]*?<\/h1>/,
    delivery: /<h1>[\s\S]*?<\/h1>/,
    handover: /<h1>[\s\S]*?<\/h1>/,
  };
  const titleTag =
    kind === "quotation"
      ? `<div class="letter-title">${escapeHtml(config.title)}</div>`
      : `<h1>${escapeHtml(config.title)}</h1>`;
  // The invoice title is the dynamic billing type ({{jenis_tagihan}}), so only the opening is inserted,
  // just above the job heading. The other documents replace their fixed title.
  if (kind === "invoice") compiled = compiled.replace("<h2>", `${opening}<h2>`);
  else compiled = compiled.replace(titles[kind], `${opening}${titleTag}`);
  compiled = compiled.replace(
    /<footer>[\s\S]*?<\/footer>/,
    "<footer>" +
      escapeHtml(config.footer) +
      "<br />" +
      escapeHtml(sharedShell.footerText) +
      " · " +
      escapeHtml(sharedShell.contactEmail) +
      (originalFooter ? "<br />" + originalFooter : "") +
      "</footer>",
  );
  // Every fixed wording is wrapped as <!--L:key-->default<!--/L-->; swap in the saved text for that key.
  compiled = compiled.replace(/<!--L:(\w+)-->([\s\S]*?)<!--\/L-->/g, (_whole, key: string, fallback: string) => {
    const value = config[key];
    return typeof value === "string" || typeof value === "number" ? escapeHtml(value) : fallback;
  });
  const before = placeholderContract(original);
  const after = placeholderContract(compiled);
  if (before.join("|") !== after.join("|")) throw new Error("Kontrak variabel dokumen berubah.");
  if (/<script\b|javascript:|on[a-z]+\s*=/i.test(compiled)) throw new Error("Konten dokumen tidak aman.");
  return { config, html: compiled, checksum: createHash("sha256").update(compiled).digest("hex") };
}

export async function getDocumentTemplateState(kind: DocumentTemplateKind) {
  const database = getDatabase();
  if (!database) return { kind, active: null, versions: [] };
  const [catalog] = await database
    .select()
    .from(documentTemplateCatalogs)
    .where(eq(documentTemplateCatalogs.kind, kind))
    .limit(1);
  const versions = await database
    .select()
    .from(documentTemplateVersions)
    .where(eq(documentTemplateVersions.kind, kind))
    .orderBy(desc(documentTemplateVersions.version))
    .limit(12);
  return { kind, active: versions.find((item) => item.id === catalog?.activeVersionId) ?? null, versions };
}

export async function getActiveDocumentTemplate(kind: DocumentTemplateKind) {
  const database = getDatabase();
  if (!database) return null;
  const [row] = await database
    .select({ version: documentTemplateVersions })
    .from(documentTemplateCatalogs)
    .innerJoin(documentTemplateVersions, eq(documentTemplateCatalogs.activeVersionId, documentTemplateVersions.id))
    .where(and(eq(documentTemplateCatalogs.kind, kind), eq(documentTemplateVersions.status, "active")))
    .limit(1);
  return row?.version ?? null;
}

/** The wording to print: the owner's saved labels from the active template version, else the defaults. */
export async function activeDocumentLabels(kind: DocumentTemplateKind) {
  const active = await getActiveDocumentTemplate(kind);
  return resolveLabels(kind, active?.config as Record<string, unknown> | null | undefined);
}

export async function resolveDocumentProviderTemplateId(kind: DocumentTemplateKind, fallback?: string) {
  const active = await getActiveDocumentTemplate(kind);
  return active?.providerTemplateId ?? fallback;
}

async function publishToDocGen(kind: DocumentTemplateKind, version: number, html: string) {
  if (localQaRendererEnabled() || process.env.NODE_ENV !== "production") {
    return `local_qa:${docGenKinds[kind]}`;
  }
  const apiKey = process.env.DOCGEN_API_KEY;
  if (!apiKey) throw new Error("Kunci DocGen belum tersedia.");
  const name = `${documentTemplateLabels[kind]} Resmi · v${version} · ${new Date().toISOString()}`;
  const response = await fetch("https://docgen.razornez.net/v1/templates", {
    method: "POST",
    headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
    body: JSON.stringify({ name, category: "Anugrah Plastik", body: html, schema: {} }),
    cache: "no-store",
  });
  const payload = (await response.json().catch(() => null)) as { template?: { id?: string } } | null;
  const id = payload?.template?.id;
  if (!response.ok || !id?.startsWith("tpl_")) throw new Error("Template belum dapat diterbitkan ke DocGen.");
  const preview = await fetch(`https://docgen.razornez.net/v1/templates/${id}/preview`, {
    method: "POST",
    headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
    body: JSON.stringify({ data: anonymousSmokeData(kind, html) }),
    cache: "no-store",
  });
  const rendered = await preview.text();
  if (!preview.ok || rendered.includes("{{") || !rendered.includes("ANUGRAH")) {
    throw new Error("Smoke render DocGen belum lolos.");
  }
  await smokeRenderPdf({ apiKey, kind, version, templateId: id, data: anonymousSmokeData(kind, html) });
  return id;
}

async function smokeRenderPdf(input: {
  apiKey: string;
  kind: DocumentTemplateKind;
  version: number;
  templateId: string;
  data: Record<string, string | boolean>;
}) {
  const headers = { Authorization: `Bearer ${input.apiKey}`, "Content-Type": "application/json" };
  const operationKey = `template-smoke-${input.kind}-v${input.version}-${randomUUID()}`;
  const response = await fetch("https://docgen.razornez.net/v1/batches", {
    method: "POST",
    headers: { ...headers, "Idempotency-Key": operationKey },
    body: JSON.stringify({
      template: input.templateId,
      items: [{ ref: operationKey, data: input.data }],
    }),
    cache: "no-store",
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    throw new Error(
      response.status === 402 ? "Kredit DocGen tidak cukup untuk smoke render." : "Smoke PDF DocGen gagal dimulai.",
    );
  }
  const batch = (await response.json().catch(() => null)) as { id?: string } | null;
  if (!batch?.id?.startsWith("batch_")) throw new Error("Jawaban smoke PDF DocGen tidak valid.");

  let outputUrl: string | null = null;
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const status = await fetch(`https://docgen.razornez.net/v1/batches/${batch.id}/documents`, {
      headers,
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
    if (!status.ok) throw new Error("Status smoke PDF DocGen belum dapat diperiksa.");
    const listing = (await status.json().catch(() => null)) as {
      data?: Array<{ status?: string; output_url?: string | null }>;
    } | null;
    const document = listing?.data?.[0];
    if (document?.status === "failed") throw new Error("Smoke PDF DocGen gagal dirender.");
    if (document?.status === "completed" && document.output_url) {
      outputUrl = document.output_url;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  if (!outputUrl) throw new Error("Smoke PDF DocGen melewati batas waktu.");

  const url = new URL(outputUrl);
  if (
    url.protocol !== "https:" ||
    (url.hostname !== "docgen.razornez.net" &&
      url.hostname !== "files.docgen.id" &&
      !url.hostname.endsWith(".docgen.id"))
  ) {
    throw new Error("Alamat smoke PDF DocGen tidak diizinkan.");
  }
  const pdf = await fetch(url, {
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
  });
  const buffer = Buffer.from(await pdf.arrayBuffer());
  if (
    !pdf.ok ||
    buffer.length < 5 ||
    buffer.length > 15 * 1024 * 1024 ||
    buffer.subarray(0, 5).toString() !== "%PDF-"
  ) {
    throw new Error("Hasil smoke DocGen bukan PDF yang valid.");
  }
}

// One sample row per document with the same columns the real render data produces.
const sampleRows: Record<DocumentTemplateKind, string> = {
  quotation:
    "<tr><td>1</td><td>Spacer contoh</td><td>Moulding baru</td><td>PP</td><td>5.000 SET</td><td>Rp100</td><td>Rp500.000</td><td>Rp50.000 (10%)</td></tr>",
  invoice:
    '<tr><td>1</td><td>Spacer contoh</td><td>PP</td><td class="number">5.000</td><td>SET</td><td class="money">Rp100</td><td class="money">Rp500.000</td><td class="money">Rp50.000 (10%)</td></tr>',
  delivery:
    '<tr><td>1</td><td>Spacer contoh</td><td>PP</td><td class="number">5.000</td><td>SET</td><td class="packaging">10</td><td class="packaging">50 × 100 pcs</td><td>Barang baik</td></tr>',
  handover:
    "<tr><td>1</td><td>Spacer contoh</td><td>10</td><td>50 × 100 pcs</td><td>5.000 SET</td><td>5.000 SET</td><td>120</td><td>Barang baik</td></tr>",
};

function anonymousSmokeData(kind: DocumentTemplateKind, html: string): Record<string, string | boolean> {
  const data: Record<string, string | boolean> = { isDummy: false, isPreview: true };
  for (const key of placeholderContract(html)) data[key] = "Not available";
  data.penerbit = "CV. ANUGRAHPLASTIK MANDIRI BANDUNG";
  data.logo =
    kind === "invoice"
      ? '<img src="/brand/quotation-logo.png" alt="Logo Anugrah Plastik" width="52" height="52" />'
      : "/brand/quotation-logo.png";
  data.nama_pelanggan = "PT SAMPLE CUSTOMER";
  data.penerima = "PENERIMA CONTOH";
  data.pic_penerima = "Ibu Dewi";
  data.alamat_penerima =
    "JL. INDUSTRI CONTOH NO. 10<br>DESA BANJARAN WETAN, KEC. BANJARAN<br>KAB. BANDUNG, PROV. JAWA BARAT";
  data.alamat_pelanggan =
    "JL. INDUSTRI CONTOH NO. 10\nDESA BANJARAN WETAN, KEC. BANJARAN\nKAB. BANDUNG, PROV. JAWA BARAT";
  data.alamat = data.alamat_pelanggan;
  data.alamat_penerbit = "Bandung, Jawa Barat";
  data.email_penerbit = "cs@anugrahplastik.com";
  data.telepon_penerbit = "0812 2339 587";
  data.situs_penerbit = "anugrahplastik.com";
  data.tanggal = "14 Oktober 2026";
  data.tanggal_kirim = "16 Oktober 2026";
  data.nomor_po = "TANPA PO";
  data.baris_barang = sampleRows[kind];
  data.kepala_diskon = "<th>Discount</th>";
  data.baris_diskon =
    "<tr><td>Discount</td><td>-Rp50.000</td></tr><tr><td>Total Price After Discount</td><td>Rp450.000</td></tr>";
  data.kepala_kemasan = '<th class="packaging">Sacks</th><th class="packaging">Plastic Packs</th>';
  data.ringkasan = [
    ["Total Price (DP 50%)", "Rp500.000"],
    ["Discount", "Rp50.000"],
    ["Total Price After Discount", "Rp450.000"],
    ["DPP Nilai Lain", "Rp412.500"],
    ["PPN 12% × DPP Nilai Lain", "Rp49.500"],
  ]
    .map(([label, value]) => `<tr><th>${label}</th><td>${value}</td></tr>`)
    .join("")
    .concat('<tr class="grand"><th>Grand Total DP</th><td>Rp499.500</td></tr>');
  const source = defaultDocumentTemplateConfigs[kind];
  Object.keys(source).forEach((key) => (data[key] = String(source[key])));
  return data;
}

function renderPreviewHtml(template: string, data: Record<string, string | boolean>) {
  let rendered = template.replace(/{{#if\s+([a-zA-Z0-9_.]+)}}([\s\S]*?){{\/if}}/g, (_, key: string, body: string) =>
    data[key] ? body : "",
  );
  rendered = rendered.replace(/{{{\s*([a-zA-Z0-9_.]+)\s*}}}/g, (_, key: string) =>
    String(data[key] ?? "Not available"),
  );
  rendered = rendered.replace(/{{\s*([a-zA-Z0-9_.]+)\s*}}/g, (_, key: string) =>
    escapeHtml(data[key] ?? "Not available"),
  );
  return rendered;
}

/** Variables the standard template uses; `raw` ones carry ready-made HTML and are written with three braces. */
export async function standardTemplateVariables(kind: DocumentTemplateKind) {
  const original = await readFile(resolve(process.cwd(), "docs/templates", sourceFiles[kind]), "utf8");
  const raw = new Set([...original.matchAll(/{{{\s*([a-zA-Z0-9_.]+)\s*}}}/g)].map((match) => match[1]));
  return templateVariables(original).map((name) => ({ name, raw: raw.has(name) }));
}

/** The standard template with the saved wording filled in; this is where the HTML editor starts. */
export async function standardTemplateHtml(kind: DocumentTemplateKind, input: unknown) {
  return (await compileDocumentTemplate(kind, input)).html;
}

/** Rendered preview of one saved version, with anonymous sample data. */
export async function renderVersionPreview(versionId: string) {
  const database = getDatabase();
  if (!database) throw new Error("Database belum terhubung.");
  const [version] = await database
    .select()
    .from(documentTemplateVersions)
    .where(eq(documentTemplateVersions.id, versionId))
    .limit(1);
  if (!version || !documentTemplateKinds.includes(version.kind as DocumentTemplateKind)) return null;
  const kind = version.kind as DocumentTemplateKind;
  const html = version.htmlSource ?? (await compileDocumentTemplate(kind, version.config)).html;
  return renderPreviewHtml(html, anonymousSmokeData(kind, html));
}

export async function renderAnonymousDocumentPreview(
  kind: DocumentTemplateKind,
  input: unknown,
  customHtml?: string | null,
) {
  const compiled = await compileDocumentTemplate(kind, input, customHtml).catch((error: unknown) => {
    if (error instanceof z.ZodError) {
      const field = String(error.issues[0]?.path[0] ?? "");
      throw new Error(`Isian "${field}" belum lengkap atau tidak valid. Periksa formulir di sebelah kiri.`);
    }
    throw error;
  });
  const html = renderPreviewHtml(compiled.html, anonymousSmokeData(kind, compiled.html));
  if (html.includes("{{")) throw new Error("Pratinjau masih memiliki variabel yang belum dirender.");
  return html;
}

export async function activateDocumentTemplate(input: {
  kind: DocumentTemplateKind;
  config: unknown;
  actorId: string;
  restoredFromId?: string;
  /** HTML written by hand in the editor; leave out to compile the standard template. */
  htmlSource?: string | null;
}) {
  const database = getDatabase();
  if (!database) throw new Error("Database belum terhubung.");
  const compiled = await compileDocumentTemplate(input.kind, input.config, input.htmlSource);
  const [latest] = await database
    .select({ version: documentTemplateVersions.version })
    .from(documentTemplateVersions)
    .where(eq(documentTemplateVersions.kind, input.kind))
    .orderBy(desc(documentTemplateVersions.version))
    .limit(1);
  const version = (latest?.version ?? 0) + 1;
  const [pending] = await database
    .insert(documentTemplateVersions)
    .values({
      kind: input.kind,
      version,
      config: compiled.config,
      htmlSource: compiled.html,
      htmlCustom: Boolean(input.htmlSource),
      compiledChecksum: compiled.checksum,
      createdBy: input.actorId,
      restoredFromId: input.restoredFromId,
    })
    .returning({ id: documentTemplateVersions.id });
  if (!pending) throw new Error("Versi dokumen tidak dapat dibuat.");
  try {
    const providerTemplateId = await publishToDocGen(input.kind, version, compiled.html);
    await database.transaction(async (tx) => {
      await tx
        .update(documentTemplateVersions)
        .set({ status: "active", providerTemplateId, activatedAt: new Date() })
        .where(eq(documentTemplateVersions.id, pending.id));
      await tx
        .insert(documentTemplateCatalogs)
        .values({ kind: input.kind, activeVersionId: pending.id })
        .onConflictDoUpdate({
          target: documentTemplateCatalogs.kind,
          set: { activeVersionId: pending.id, updatedAt: new Date() },
        });
    });
    return { id: pending.id, version, providerTemplateId };
  } catch (error) {
    await database
      .update(documentTemplateVersions)
      .set({ status: "failed", failureCode: error instanceof Error ? error.message.slice(0, 80) : "publish_failed" })
      .where(eq(documentTemplateVersions.id, pending.id));
    throw error;
  }
}

export async function republishActiveDocumentTemplates(actorId: string) {
  const database = getDatabase();
  if (!database) throw new Error("Database belum terhubung.");
  const prepared: Array<{
    id: string;
    kind: DocumentTemplateKind;
    version: number;
    html: string;
  }> = [];
  const activeTemplates = await Promise.all(documentTemplateKinds.map((kind) => getActiveDocumentTemplate(kind)));
  const missingIndex = activeTemplates.findIndex((template) => !template);
  if (missingIndex >= 0)
    throw new Error(documentTemplateLabels[documentTemplateKinds[missingIndex]] + " belum memiliki versi aktif.");
  for (const [index, kind] of documentTemplateKinds.entries()) {
    const active = activeTemplates[index]!;
    const compiled = await compileDocumentTemplate(kind, active.config, customHtmlOf(active));
    const [latest] = await database
      .select({ version: documentTemplateVersions.version })
      .from(documentTemplateVersions)
      .where(eq(documentTemplateVersions.kind, kind))
      .orderBy(desc(documentTemplateVersions.version))
      .limit(1);
    const version = (latest?.version ?? 0) + 1;
    const [pending] = await database
      .insert(documentTemplateVersions)
      .values({
        kind,
        version,
        config: compiled.config,
        htmlSource: compiled.html,
        htmlCustom: active.htmlCustom,
        compiledChecksum: compiled.checksum,
        createdBy: actorId,
        restoredFromId: active.id,
      })
      .returning({ id: documentTemplateVersions.id });
    if (!pending) throw new Error(documentTemplateLabels[kind] + " tidak dapat disiapkan.");
    prepared.push({ id: pending.id, kind, version, html: compiled.html });
  }
  try {
    const published: Array<{
      id: string;
      kind: DocumentTemplateKind;
      version: number;
      html: string;
      providerTemplateId: string;
    }> = [];
    for (const item of prepared) {
      const providerTemplateId = await publishToDocGen(item.kind, item.version, item.html);
      published.push({ ...item, providerTemplateId });
    }
    await database.transaction(async (tx) => {
      for (const item of published) {
        await tx
          .update(documentTemplateVersions)
          .set({ status: "active", providerTemplateId: item.providerTemplateId, activatedAt: new Date() })
          .where(eq(documentTemplateVersions.id, item.id));
        await tx
          .insert(documentTemplateCatalogs)
          .values({ kind: item.kind, activeVersionId: item.id })
          .onConflictDoUpdate({
            target: documentTemplateCatalogs.kind,
            set: { activeVersionId: item.id, updatedAt: new Date() },
          });
      }
    });
    return published;
  } catch (error) {
    await database.transaction(async (tx) => {
      for (const item of prepared) {
        await tx
          .update(documentTemplateVersions)
          .set({ status: "failed", failureCode: "shared_shell_publish_failed" })
          .where(eq(documentTemplateVersions.id, item.id));
      }
    });
    throw error;
  }
}

export function parseDocumentTemplateForm(kind: DocumentTemplateKind, formData: FormData) {
  const values = Object.fromEntries(
    Object.keys(documentTemplateSchemas[kind].shape).map((key) => [key, String(formData.get(key) ?? "").trim()]),
  );
  return documentTemplateSchemas[kind].safeParse(values);
}

export function documentTemplateFormId() {
  return randomUUID();
}
