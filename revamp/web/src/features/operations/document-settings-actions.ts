"use server";

import { eq, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { getSession } from "@/lib/auth/session";
import { getDatabase } from "@/lib/database/client";
import {
  auditLogs,
  deliveryNumberCounters,
  documentTemplateVersions,
  handoverNumberCounters,
  invoiceIssuerSettings,
  invoiceNumberCounters,
  quotationNumberCounters,
} from "@/lib/database/schema";
import {
  activateDocumentTemplate,
  customHtmlOf,
  defaultDocumentTemplateConfigs,
  documentTemplateKinds,
  getActiveDocumentTemplate,
  parseDocumentTemplateForm,
  TemplateHtmlError,
  type DocumentTemplateKind,
} from "./document-templates";
import { readInvoiceLogo } from "./invoice-logo";
import { documentSettingsUrl, safeDocumentReturnTo } from "./document-return";

const text = (form: FormData, name: string) => String(form.get(name) ?? "").trim();

async function admin() {
  const user = await getSession();
  if (!user || user.role !== "admin") redirect("/admin");
  return user;
}

function refreshDocumentRoutes() {
  revalidatePath("/admin/settings/documents");
  revalidatePath("/admin/settings/templates");
  revalidatePath("/admin/settings/quotation");
  revalidatePath("/admin/settings/invoice");
  revalidatePath("/admin/settings/delivery");
  revalidatePath("/admin/settings/handover");
  revalidatePath("/admin/transactions");
  revalidatePath("/admin/transactions/[id]", "page");
}

const profileSchema = z.object({
  legalName: z.string().min(3).max(180),
  address: z.string().min(8).max(1000),
  phone: z.string().min(6).max(60),
  email: z.email().max(255),
  website: z.string().max(255),
  taxId: z.string().max(40),
  bankName: z.string().min(2).max(100),
  bankAccountNo: z.string().min(5).max(80),
  bankAccountName: z.string().min(3).max(180),
  signerName: z.string().min(3).max(120),
  signerTitle: z.string().min(2).max(100),
  logoPath: z.enum([
    "/brand/quotation-logo.png",
    "/brand/anugrah-plastik-social-logo-v1.png",
    "/brand/anugrah-plastik-mark.png",
  ]),
});

export async function saveAndActivateIssuer(formData: FormData) {
  const user = await admin();
  const returnTo = safeDocumentReturnTo(text(formData, "returnTo"));
  const parsed = profileSchema.safeParse(
    Object.fromEntries(Object.keys(profileSchema.shape).map((name) => [name, text(formData, name)])),
  );
  if (!parsed.success) {
    const field = String(parsed.error.issues[0]?.path[0] ?? "form");
    redirect(documentSettingsUrl({ section: "identity", error: "identity-validation", field }, returnTo));
  }
  try {
    await readInvoiceLogo(parsed.data.logoPath);
  } catch {
    redirect(documentSettingsUrl({ section: "identity", error: "logo" }, returnTo));
  }
  const database = getDatabase();
  if (!database) redirect(documentSettingsUrl({ section: "identity", error: "database" }, returnTo));
  try {
    await database.transaction(async (tx) => {
      await tx
        .insert(invoiceIssuerSettings)
        .values({ id: 1, ...parsed.data, approvedAt: new Date(), approvedBy: user.id })
        .onConflictDoUpdate({
          target: invoiceIssuerSettings.id,
          set: { ...parsed.data, approvedAt: new Date(), approvedBy: user.id, updatedAt: new Date() },
        });
      await tx.insert(auditLogs).values({
        actorId: user.id,
        action: "documents.issuer_activated",
        entityType: "document_settings",
        entityId: "issuer",
        metadata: { fields: Object.keys(parsed.data) },
      });
    });
  } catch {
    redirect(documentSettingsUrl({ section: "identity", error: "save" }, returnTo));
  }
  refreshDocumentRoutes();
  redirect(documentSettingsUrl({ section: "identity", status: "identity-saved" }, returnTo));
}

const counterSchema = z.object({
  kind: z.enum(documentTemplateKinds),
  year: z.coerce.number().int().min(2020).max(2100),
  lastValue: z.coerce.number().int().min(0).max(999999),
});

export async function initializeDocumentCounter(formData: FormData) {
  const user = await admin();
  const returnTo = safeDocumentReturnTo(text(formData, "returnTo"));
  const parsed = counterSchema.safeParse({
    kind: text(formData, "kind"),
    year: text(formData, "year"),
    lastValue: text(formData, "lastValue"),
  });
  if (!parsed.success) redirect(documentSettingsUrl({ section: "numbers", error: "counter-validation" }, returnTo));
  const database = getDatabase();
  if (!database) redirect(documentSettingsUrl({ section: "numbers", error: "database" }, returnTo));
  const tables = {
    quotation: quotationNumberCounters,
    invoice: invoiceNumberCounters,
    delivery: deliveryNumberCounters,
    handover: handoverNumberCounters,
  } as const;
  const table = tables[parsed.data.kind];
  try {
    await database.transaction(async (tx) => {
      const [created] = await tx
        .insert(table)
        .values({
          referenceYear: parsed.data.year,
          lastValue: parsed.data.lastValue,
          initializedBy: user.id,
        })
        .onConflictDoNothing()
        .returning({ referenceYear: table.referenceYear });
      if (!created) throw new Error("exists");
      await tx.insert(auditLogs).values({
        actorId: user.id,
        action: `${parsed.data.kind}.counter_initialized`,
        entityType: "document_counter",
        entityId: `${parsed.data.kind}:${parsed.data.year}`,
        metadata: { lastValue: parsed.data.lastValue },
      });
    });
  } catch {
    redirect(documentSettingsUrl({ section: "numbers", error: "counter-exists" }, returnTo));
  }
  refreshDocumentRoutes();
  redirect(documentSettingsUrl({ section: "numbers", status: "counter-saved", kind: parsed.data.kind }, returnTo));
}

const numberPrefixes = { quotation: "SP", invoice: "INV", delivery: "SJ", handover: "STB" } as const;

/** Highest running number already printed on a real document this year, read from the stored numbers. */
async function highestIssuedSequence(
  tx: { execute: (query: ReturnType<typeof sql>) => Promise<{ rows: Record<string, unknown>[] }> },
  kind: DocumentTemplateKind,
  year: number,
) {
  const pattern = `${numberPrefixes[kind]}/AMB/%/${year}`;
  const query =
    kind === "quotation"
      ? sql`select quotation_no as value from business_transactions where quotation_no like ${pattern}`
      : kind === "invoice"
        ? sql`select invoice_no as value from transaction_invoices where invoice_no like ${pattern}`
        : kind === "delivery"
          ? sql`select delivery_no as value from shipments where delivery_no like ${pattern}`
          : sql`select handover_no as value from shipments where handover_no like ${pattern}`;
  const matcher = new RegExp(`^${numberPrefixes[kind]}/AMB/(\\d{1,6})/[IVX]+/${year}$`);
  return (await tx.execute(query)).rows.reduce((highest, row) => {
    const found = matcher.exec(String(row.value ?? ""));
    return found ? Math.max(highest, Number(found[1])) : highest;
  }, 0);
}

/**
 * Changes the running number of a document type. The next document gets lastValue + 1, so the value
 * may never be lower than a number that is already printed; that would hand out a duplicate.
 */
export async function updateDocumentCounter(formData: FormData) {
  const user = await admin();
  const returnTo = safeDocumentReturnTo(text(formData, "returnTo"));
  const parsed = counterSchema.safeParse({
    kind: text(formData, "kind"),
    year: text(formData, "year"),
    lastValue: text(formData, "lastValue"),
  });
  if (!parsed.success) redirect(documentSettingsUrl({ section: "numbers", error: "counter-validation" }, returnTo));
  const database = getDatabase();
  if (!database) redirect(documentSettingsUrl({ section: "numbers", error: "database" }, returnTo));
  const { kind, year, lastValue } = parsed.data;
  const tables = {
    quotation: quotationNumberCounters,
    invoice: invoiceNumberCounters,
    delivery: deliveryNumberCounters,
    handover: handoverNumberCounters,
  } as const;
  const table = tables[kind];
  let failure: Record<string, string> | null = null;
  try {
    await database.transaction(async (tx) => {
      const [current] = await tx
        .select({ lastValue: table.lastValue })
        .from(table)
        .where(eq(table.referenceYear, year))
        .for("update");
      if (!current) {
        failure = { error: "counter-missing" };
        return;
      }
      const highest = await highestIssuedSequence(tx, kind, year);
      if (lastValue < highest) {
        failure = { error: "counter-too-low", kind, highest: String(highest) };
        return;
      }
      if (lastValue === current.lastValue) return;
      await tx.update(table).set({ lastValue, updatedAt: new Date() }).where(eq(table.referenceYear, year));
      await tx.insert(auditLogs).values({
        actorId: user.id,
        action: `${kind}.counter_changed`,
        entityType: "document_counter",
        entityId: `${kind}:${year}`,
        metadata: { previous: current.lastValue, lastValue },
      });
    });
  } catch {
    redirect(documentSettingsUrl({ section: "numbers", error: "counter-save" }, returnTo));
  }
  if (failure) redirect(documentSettingsUrl({ section: "numbers", ...(failure as Record<string, string>) }, returnTo));
  refreshDocumentRoutes();
  redirect(documentSettingsUrl({ section: "numbers", status: "counter-saved", kind }, returnTo));
}

export async function saveDocumentTemplate(formData: FormData) {
  const user = await admin();
  const kindValue = text(formData, "kind");
  if (!documentTemplateKinds.includes(kindValue as DocumentTemplateKind)) {
    redirect("/admin/settings/templates?area=pdf&error=kind");
  }
  const kind = kindValue as DocumentTemplateKind;
  const parsed = parseDocumentTemplateForm(kind, formData);
  if (!parsed.success) {
    const field = String(parsed.error.issues[0]?.path[0] ?? "form");
    redirect(`/admin/settings/templates?area=pdf&kind=${kind}&error=validation&field=${encodeURIComponent(field)}`);
  }
  try {
    const result = await activateDocumentTemplate({ kind, config: parsed.data, actorId: user.id });
    const database = getDatabase();
    await database?.insert(auditLogs).values({
      actorId: user.id,
      action: "document_template.activated",
      entityType: "document_template",
      entityId: result.id,
      metadata: { kind, version: result.version, providerTemplateId: result.providerTemplateId },
    });
  } catch {
    redirect(`/admin/settings/templates?area=pdf&kind=${kind}&error=publish`);
  }
  refreshDocumentRoutes();
  redirect(`/admin/settings/templates?area=pdf&kind=${kind}&status=saved`);
}

/** Saves hand-written template HTML as a new version. The wording settings of the active version are kept. */
export async function saveDocumentTemplateHtml(formData: FormData) {
  const user = await admin();
  const kindValue = text(formData, "kind");
  if (!documentTemplateKinds.includes(kindValue as DocumentTemplateKind)) {
    redirect("/admin/settings/templates?area=pdf&error=kind");
  }
  const kind = kindValue as DocumentTemplateKind;
  const html = String(formData.get("html") ?? "").replace(/\r\n/g, "\n");
  const active = await getActiveDocumentTemplate(kind);
  const config = { ...defaultDocumentTemplateConfigs[kind], ...((active?.config as object | null) ?? {}) };
  let failure: string | null = null;
  try {
    const result = await activateDocumentTemplate({ kind, config, actorId: user.id, htmlSource: html });
    await getDatabase()
      ?.insert(auditLogs)
      .values({
        actorId: user.id,
        action: "document_template.html_activated",
        entityType: "document_template",
        entityId: result.id,
        metadata: { kind, version: result.version, length: html.length },
      });
  } catch (error) {
    failure = error instanceof TemplateHtmlError ? error.problems.slice(0, 3).join(" ") : "";
  }
  if (failure !== null) {
    const detail = failure ? `&detail=${encodeURIComponent(failure.slice(0, 500))}` : "";
    redirect(
      `/admin/settings/templates?area=pdf&kind=${kind}&mode=html&error=${failure ? "html" : "publish"}${detail}`,
    );
  }
  refreshDocumentRoutes();
  redirect(`/admin/settings/templates?area=pdf&kind=${kind}&mode=html&status=saved`);
}

export async function restoreDocumentTemplate(formData: FormData) {
  const user = await admin();
  const id = z.uuid().safeParse(text(formData, "versionId"));
  if (!id.success) redirect("/admin/settings/templates?area=pdf&error=version");
  const database = getDatabase();
  if (!database) redirect("/admin/settings/templates?area=pdf&error=database");
  const [source] = await database
    .select()
    .from(documentTemplateVersions)
    .where(eq(documentTemplateVersions.id, id.data))
    .limit(1);
  if (!source || !documentTemplateKinds.includes(source.kind as DocumentTemplateKind)) {
    redirect("/admin/settings/templates?area=pdf&error=version");
  }
  const kind = source.kind as DocumentTemplateKind;
  try {
    await activateDocumentTemplate({
      kind,
      config: source.config,
      actorId: user.id,
      restoredFromId: source.id,
      htmlSource: customHtmlOf(source),
    });
  } catch {
    redirect(`/admin/settings/templates?area=pdf&kind=${kind}&error=publish`);
  }
  refreshDocumentRoutes();
  redirect(`/admin/settings/templates?area=pdf&kind=${kind}&status=restored`);
}
