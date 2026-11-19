// Local-only bootstrap for the four approved source templates. It never calls DocGen.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { config } from "dotenv";
import pg from "pg";

config({ path: ".env.local" });
const url = new URL(process.env.DATABASE_URL || "");
if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
  throw new Error("Bootstrap template hanya boleh dijalankan pada database lokal.");
}

const templates = {
  quotation: {
    file: "penawaran-docgen.html",
    provider: "local_qa:QUOTATION",
    config: {
      title: "QUOTATION",
      opening: "Dear Sir/Madam, please find our quotation for your requirements.",
      footer: "This document is issued electronically by Anugrah Plastik.",
      signatureLabel: "Yours sincerely,",
      validityDays: 7,
      freight: "To be agreed separately.",
      payment: "Down payment 50%; remaining 50% after the goods are received.",
      leadTime: "Work starts after the PO and down payment are received.",
      notes: "Attached drawings and specifications form part of this quotation.",
    },
  },
  invoice: {
    file: "invoice-resmi-docgen.html",
    provider: "local_qa:INVOICE",
    config: {
      title: "INVOICE",
      opening: "Below are the billing details for the agreed work.",
      footer: "Please quote the invoice number when confirming payment.",
      signatureLabel: "Yours sincerely,",
      paymentTerms: "Payment is due by the due date.",
      footerNote: "Confirm payment through the official Anugrah Plastik contacts.",
    },
  },
  delivery: {
    file: "surat-jalan-docgen.html",
    provider: "local_qa:DELIVERY",
    config: {
      title: "DELIVERY NOTE",
      opening: "Please check the goods and packaging on receipt.",
      footer:
        "A printed name is not a signature or proof of receipt. Receipt is recorded through the handover receipt.",
      signatureLabel: "Receiver",
      receiptInstruction: "Check the quantity and condition of the goods before signing the receipt.",
      notes: "Report any discrepancy or damage to the transaction PIC.",
    },
  },
  handover: {
    file: "bast-docgen.html",
    provider: "local_qa:BAST",
    config: {
      title: "GOODS HANDOVER RECEIPT",
      opening: "This document records the handover and receipt of goods.",
      footer: "A printed name is not a signature. Upload the signed copy as proof of receipt.",
      signatureLabel: "Receiver",
      acceptanceStatement: "The goods have been checked against the quantity and condition listed.",
      conditionNotes: "Record any discrepancy, damage, or required follow-up.",
    },
  },
};

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
try {
  for (const [kind, template] of Object.entries(templates)) {
    const current = await client.query("select active_version_id from document_template_catalogs where kind = $1", [
      kind,
    ]);
    if (current.rows[0]?.active_version_id) continue;
    const html = await readFile(`docs/templates/${template.file}`, "utf8");
    const checksum = createHash("sha256").update(html).digest("hex");
    await client.query("begin");
    try {
      const inserted = await client.query(
        `insert into document_template_versions
          (kind, version, config, compiled_checksum, provider_template_id, status, activated_at)
         values ($1, 1, $2::jsonb, $3, $4, 'active', now()) returning id`,
        [kind, JSON.stringify(template.config), checksum, template.provider],
      );
      await client.query(
        "update document_template_catalogs set active_version_id = $2, updated_at = now() where kind = $1",
        [kind, inserted.rows[0].id],
      );
      await client.query("commit");
    } catch (error) {
      await client.query("rollback");
      throw error;
    }
  }
  process.stdout.write("Empat template dokumen lokal aktif.\n");
} finally {
  await client.end();
}
