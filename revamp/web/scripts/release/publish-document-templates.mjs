#!/usr/bin/env node

import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import pg from "pg";

const confirmation = process.env.DOCUMENT_TEMPLATE_RELEASE_CONFIRM;
const connectionString = process.env.DATABASE_URL;
const apiKey = process.env.DOCGEN_API_KEY;
const selectedKind = process.env.DOCUMENT_TEMPLATE_KIND || null;

if (confirmation !== "publish-official-v1") {
  console.error("Refusing to publish without DOCUMENT_TEMPLATE_RELEASE_CONFIRM=publish-official-v1.");
  process.exit(2);
}
if (!connectionString || !apiKey) {
  console.error("DATABASE_URL and DOCGEN_API_KEY must come from the root-only production environment.");
  process.exit(2);
}

const databaseUrl = new URL(connectionString);
const productionContext =
  process.platform === "linux" &&
  process.cwd().startsWith("/srv/anugrahplastik/") &&
  process.env.APP_ORIGIN?.replace(/\/$/, "") === "https://anugrahplastik.com" &&
  databaseUrl.pathname === "/anugrahplastik";
if (!productionContext) {
  console.error("The official publisher must run from the production VPS against the dedicated database.");
  process.exit(2);
}

const templates = {
  quotation: {
    label: "Penawaran Resmi",
    file: "penawaran-docgen.html",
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
    label: "Invoice Resmi",
    file: "invoice-resmi-docgen.html",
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
    label: "Surat Jalan Resmi",
    file: "surat-jalan-docgen.html",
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
    label: "STB Resmi",
    file: "bast-docgen.html",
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

if (selectedKind && !Object.hasOwn(templates, selectedKind)) {
  console.error("DOCUMENT_TEMPLATE_KIND must be quotation, invoice, delivery, or handover.");
  process.exit(2);
}

const headers = { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" };

function placeholderContract(html) {
  return [...new Set([...html.matchAll(/{{{?\s*([a-zA-Z0-9_.]+)\s*}?}}/g)].map((match) => match[1]))].sort();
}

// One sample row per document with the same columns the application renders.
const sampleRows = {
  quotation:
    "<tr><td>1</td><td>Spacer contoh</td><td>Moulding baru</td><td>PP</td><td>5.000 SET</td><td>Rp100</td><td>Rp500.000</td><td>Rp50.000 (10%)</td></tr>",
  invoice:
    '<tr><td>1</td><td>Spacer contoh</td><td>PP</td><td class="number">5.000</td><td>SET</td><td class="money">Rp100</td><td class="money">Rp500.000</td><td class="money">Rp50.000 (10%)</td></tr>',
  delivery:
    '<tr><td>1</td><td>Spacer contoh</td><td>PP</td><td class="number">5.000</td><td>SET</td><td class="packaging">10</td><td class="packaging">50 × 100 pcs</td><td>Barang baik</td></tr>',
  handover:
    "<tr><td>1</td><td>Spacer contoh</td><td>10</td><td>50 × 100 pcs</td><td>5.000 SET</td><td>5.000 SET</td><td>120</td><td>Barang baik</td></tr>",
};

function anonymousData(kind, html) {
  const data = { isDummy: false, isPreview: true };
  for (const key of placeholderContract(html)) data[key] = "Not available";
  data.penerbit = "CV. ANUGRAHPLASTIK MANDIRI BANDUNG";
  data.nama_pelanggan = "PT SAMPLE CUSTOMER";
  data.penerima = "PENERIMA CONTOH";
  data.baris_barang = sampleRows[kind] ?? sampleRows.invoice;
  data.kepala_diskon = "<th>Discount</th>";
  data.baris_diskon =
    "<tr><td>Discount</td><td>-Rp50.000</td></tr><tr><td>Total Price After Discount</td><td>Rp450.000</td></tr>";
  data.kepala_kemasan = '<th class="packaging">Sacks</th><th class="packaging">Plastic Packs</th>';
  data.ringkasan = '<tr class="grand"><th>Grand Total</th><td>Rp1.000</td></tr>';
  return data;
}

async function requestJson(url, options, message) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(30_000), cache: "no-store" });
  const payload = await response.json().catch(() => null);
  if (!response.ok) throw new Error(response.status === 402 ? "Kredit DocGen tidak cukup." : message);
  return payload;
}

async function smokePdf(templateId, kind, html) {
  const operationKey = `official-template-${kind}-${randomUUID()}`;
  const batch = await requestJson(
    "https://docgen.razornez.net/v1/batches",
    {
      method: "POST",
      headers: { ...headers, "Idempotency-Key": operationKey },
      body: JSON.stringify({ template: templateId, items: [{ ref: operationKey, data: anonymousData(kind, html) }] }),
    },
    `Smoke PDF ${kind} gagal dimulai.`,
  );
  if (!batch?.id?.startsWith("batch_")) throw new Error(`Batch smoke ${kind} tidak valid.`);

  let outputUrl;
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const listing = await requestJson(
      `https://docgen.razornez.net/v1/batches/${batch.id}/documents`,
      { headers },
      `Status smoke PDF ${kind} gagal dibaca.`,
    );
    const document = listing?.data?.[0];
    if (document?.status === "failed") throw new Error(`Smoke PDF ${kind} gagal dirender.`);
    if (document?.status === "completed" && document.output_url) {
      outputUrl = document.output_url;
      break;
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 1000));
  }
  if (!outputUrl) throw new Error(`Smoke PDF ${kind} melewati batas waktu.`);

  const url = new URL(outputUrl);
  const allowedHost =
    url.protocol === "https:" &&
    (url.hostname === "docgen.razornez.net" ||
      url.hostname === "files.docgen.id" ||
      url.hostname.endsWith(".docgen.id"));
  if (!allowedHost) throw new Error(`Alamat PDF ${kind} tidak diizinkan.`);
  const response = await fetch(url, {
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
    cache: "no-store",
  });
  const bytes = Buffer.from(await response.arrayBuffer());
  if (
    !response.ok ||
    bytes.length < 5 ||
    bytes.length > 15 * 1024 * 1024 ||
    bytes.subarray(0, 5).toString() !== "%PDF-"
  ) {
    throw new Error(`Hasil smoke ${kind} bukan PDF yang valid.`);
  }
}

async function publish(kind, template, html) {
  const created = await requestJson(
    "https://docgen.razornez.net/v1/templates",
    {
      method: "POST",
      headers,
      body: JSON.stringify({
        name: `${template.label} · initial · ${new Date().toISOString()}`,
        category: "Anugrah Plastik",
        body: html,
        schema: {},
      }),
    },
    `Template ${kind} gagal dibuat.`,
  );
  const templateId = created?.template?.id;
  if (!templateId?.startsWith("tpl_")) throw new Error(`ID template ${kind} tidak valid.`);
  const previewResponse = await fetch(`https://docgen.razornez.net/v1/templates/${templateId}/preview`, {
    method: "POST",
    headers,
    body: JSON.stringify({ data: anonymousData(kind, html) }),
    signal: AbortSignal.timeout(30_000),
    cache: "no-store",
  });
  const preview = await previewResponse.text();
  if (!previewResponse.ok || preview.includes("{{") || !preview.includes("ANUGRAH")) {
    throw new Error(`Preview ${kind} tidak lolos.`);
  }
  await smokePdf(templateId, kind, html);
  return templateId;
}

const kinds = selectedKind ? [selectedKind] : Object.keys(templates);
const prepared = [];
for (const kind of kinds) {
  const template = templates[kind];
  const html = await readFile(resolve(process.cwd(), "docs/templates", template.file), "utf8");
  if (/<script\b|javascript:|on[a-z]+\s*=/i.test(html)) throw new Error(`Template ${kind} tidak aman.`);
  const providerTemplateId = await publish(kind, template, html);
  prepared.push({
    kind,
    config: template.config,
    checksum: createHash("sha256").update(html).digest("hex"),
    providerTemplateId,
  });
  process.stdout.write(`${template.label}: smoke PDF lolos.\n`);
}

const pool = new pg.Pool({ connectionString, max: 1 });
const client = await pool.connect();
try {
  await client.query("begin");
  const actor = await client.query(
    "select id from users where role = 'admin' and is_active = true order by created_at asc limit 1",
  );
  const actorId = actor.rows[0]?.id ?? null;
  for (const item of prepared) {
    await client.query("select kind from document_template_catalogs where kind = $1 for update", [item.kind]);
    const current = await client.query(
      `select v.config from document_template_catalogs c
       join document_template_versions v on v.id = c.active_version_id
       where c.kind = $1`,
      [item.kind],
    );
    const latest = await client.query(
      "select coalesce(max(version), 0)::integer as version from document_template_versions where kind = $1",
      [item.kind],
    );
    const version = latest.rows[0].version + 1;
    const inserted = await client.query(
      `insert into document_template_versions
        (kind, version, config, compiled_checksum, provider_template_id, status, created_by, activated_at)
       values ($1, $2, $3::jsonb, $4, $5, 'active', $6, now()) returning id`,
      [
        item.kind,
        version,
        JSON.stringify(current.rows[0]?.config ?? item.config),
        item.checksum,
        item.providerTemplateId,
        actorId,
      ],
    );
    await client.query(
      `insert into document_template_catalogs (kind, active_version_id)
       values ($1, $2)
       on conflict (kind) do update set active_version_id = excluded.active_version_id, updated_at = now()`,
      [item.kind, inserted.rows[0].id],
    );
  }
  await client.query(
    `insert into audit_logs (actor_id, action, entity_type, entity_id, metadata)
     values ($1, 'document_templates.initial_release', 'document_template', 'official-v1', $2::jsonb)`,
    [
      actorId,
      JSON.stringify({
        kinds: prepared.map((item) => item.kind),
        checksums: Object.fromEntries(prepared.map((item) => [item.kind, item.checksum])),
      }),
    ],
  );
  await client.query("commit");
  process.stdout.write(`${prepared.length} template resmi aktif dalam satu transaksi database.\n`);
} catch (error) {
  await client.query("rollback");
  throw error;
} finally {
  client.release();
  await pool.end();
}
