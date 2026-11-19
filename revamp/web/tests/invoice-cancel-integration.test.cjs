/* eslint-disable @typescript-eslint/no-require-imports -- Local database regression harness; external providers are blocked. */
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { readFileSync } = require("node:fs");
const Module = require("node:module");
const { resolve, dirname } = require("node:path");
const test = require("node:test");
const ts = require("typescript");

function load(filename, stubs = {}, cache = new Map()) {
  if (cache.has(filename)) return cache.get(filename);
  const item = new Module(filename, module);
  item.filename = filename;
  item.paths = module.paths;
  item.require = (id) =>
    stubs[id] ??
    (id.startsWith("@/")
      ? load(resolve(__dirname, "../src", `${id.slice(2)}.ts`), stubs, cache)
      : id.startsWith(".")
        ? load(resolve(dirname(filename), `${id}.ts`), stubs, cache)
        : require(id));
  item._compile(
    ts.transpileModule(readFileSync(filename, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    }).outputText,
    filename,
  );
  cache.set(filename, item.exports);
  return item.exports;
}
function form(values) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

test("Cancelling an invoice keeps the archive, unlocks the quotation and refuses unsafe cases", async (context) => {
  require("dotenv").config({ path: resolve(__dirname, "../.env.local"), quiet: true });
  if (
    !process.env.DATABASE_URL ||
    !["127.0.0.1", "localhost", "[::1]"].includes(new URL(process.env.DATABASE_URL).hostname)
  )
    return context.skip("Local database required");
  const { Pool } = require("pg");
  const { drizzle } = require("drizzle-orm/node-postgres");
  const schema = load(resolve(__dirname, "../src/lib/database/schema.ts"));
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1, options: "-c statement_timeout=15000" });
  const transactionId = randomUUID();
  const customerId = randomUUID();
  const dp = randomUUID();
  const final = randomUUID();
  const dpDocument = randomUUID();
  let role = "admin";
  let actor;
  const blocked = async () => {
    throw new Error("External provider blocked in invoice QA");
  };
  const stubs = {
    "@/lib/database/schema": schema,
    "@/lib/database/client": { getDatabase: () => drizzle({ client: pool, schema }) },
    "@/lib/auth/session": { getSession: async () => (role ? { ...actor, role } : null) },
    "next/cache": { revalidatePath: () => {} },
    "next/navigation": {
      redirect: (destination) => {
        throw new Error(`QA_REDIRECT:${destination}`);
      },
    },
    "./docgen": { renderDocGenPdf: blocked, assertDocGenTestTransaction: blocked, quotationTemplateReady: () => false },
  };
  const workflow = load(resolve(__dirname, "../src/features/operations/workflow-actions.ts"), stubs);
  const actions = load(resolve(__dirname, "../src/features/operations/actions.ts"), stubs);
  const state = async () =>
    (
      await pool.query("select payment_status, commercial_status from business_transactions where id=$1", [
        transactionId,
      ])
    ).rows[0];
  const invoiceStatus = async (id) =>
    (await pool.query("select status from transaction_invoices where id=$1", [id])).rows[0].status;
  try {
    actor = (
      await pool.query("select id,name from users where role='admin' and is_active=true order by created_at limit 1")
    ).rows[0];
    assert(actor, "Active local administrator required");
    await pool.query(
      "insert into customers(id,code,legal_name,display_name) values($1,$2,'[UJI] Batal invoice','[UJI] Batal invoice')",
      [customerId, `QA-${customerId.slice(0, 8)}`],
    );
    await pool.query(
      "insert into business_transactions(id,reference_no,customer_id,owner_id,title,data_class,commercial_status,payment_status,fulfilment_status) values($1,$2,$3,$4,'[UJI] Batal invoice','test','invoice_issued','awaiting_payment','not_released')",
      [transactionId, `QA-CAN-${transactionId.slice(0, 8)}`, customerId, actor.id],
    );
    await pool.query(
      "insert into transaction_documents(id,transaction_id,type,status,document_no) values($1,$2,'purchase_order','received','UJI-PO')",
      [randomUUID(), transactionId],
    );
    await pool.query(
      "insert into transaction_invoices(id,transaction_id,invoice_no,kind,amount,status,issued_at,created_at) values($1,$2,$3,'dp',400,'issued',now() - interval '1 hour',now() - interval '1 hour')",
      [dp, transactionId, `QA-CAN-${transactionId.slice(0, 8)}-DP`],
    );
    await pool.query(
      "insert into transaction_invoices(id,transaction_id,invoice_no,kind,amount,status,issued_at,created_at) values($1,$2,$3,'final',600,'sent',now(),now())",
      [final, transactionId, `QA-CAN-${transactionId.slice(0, 8)}-FINAL`],
    );
    await pool.query(
      "insert into transaction_documents(id,transaction_id,invoice_id,type,direction,status,document_no) values($1,$2,$3,'invoice_dp','outbound','ready','UJI-DP')",
      [dpDocument, transactionId, dp],
    );

    // Roles and input.
    role = "sales";
    await assert.rejects(workflow.cancelInvoice(form({ invoiceId: dp, reason: "[UJI] salah" })), /administrator/);
    role = "admin";
    {
      const result = await workflow.cancelInvoice(form({ invoiceId: dp, reason: "x" }));
      assert.equal(result.ok, false, result.message);
      assert.match(result.message, /minimal 5 karakter/);
    }

    // Only the newest invoice can go first.
    {
      const result = await workflow.cancelInvoice(form({ invoiceId: dp, reason: "[UJI] urutan salah" }));
      assert.equal(result.ok, false, result.message);
      assert.ok(result.message.length > 10, "a refusal always says why");
    }
    assert.equal(await invoiceStatus(dp), "issued", "a refused cancellation changes nothing");

    {
      const result = await workflow.cancelInvoice(form({ invoiceId: final, reason: "[UJI] jumlah tagihan salah" }));
      assert.equal(result.ok, true, result.message);
      assert.match(result.message, /Invoice dibatalkan/);
    }
    assert.equal(await invoiceStatus(final), "cancelled");
    assert.deepEqual(await state(), { payment_status: "awaiting_payment", commercial_status: "invoice_issued" });
    const audit = (
      await pool.query(
        "select metadata from audit_logs where entity_id=$1 and action='transaction.invoice_cancelled'",
        [transactionId],
      )
    ).rows;
    assert.equal(audit.length, 1);
    assert.equal(audit[0].metadata.reason, "[UJI] jumlah tagihan salah");
    {
      const result = await workflow.cancelInvoice(form({ invoiceId: final, reason: "[UJI] sekali lagi" }));
      assert.equal(result.ok, false, result.message);
      assert.ok(result.message.length > 10, "a refusal always says why");
    }

    // A payment the remaining invoices cannot cover blocks the cancellation.
    const paymentId = randomUUID();
    await pool.query(
      "insert into transaction_financial_entries(id,transaction_id,kind,direction,amount,occurred_at,status) values($1,$2,'customer_payment','in',400,now(),'verified')",
      [paymentId, transactionId],
    );
    {
      const result = await workflow.cancelInvoice(form({ invoiceId: dp, reason: "[UJI] sudah dibayar" }));
      assert.equal(result.ok, false, result.message);
      assert.ok(result.message.length > 10, "a refusal always says why");
    }
    assert.equal(await invoiceStatus(dp), "issued");

    // The way out: void the payment (admin only, with a reason). The entry is kept, but no longer counts.
    role = "sales";
    await assert.rejects(
      actions.voidTransactionPayment(form({ entryId: paymentId, reason: "[UJI] dobel" })),
      /tidak memiliki akses/,
    );
    role = "admin";
    {
      const result = await actions.voidTransactionPayment(form({ entryId: paymentId, reason: "x" }));
      assert.equal(result.ok, false, result.message);
      assert.match(result.message, /minimal 5 karakter/);
    }
    {
      const result = await actions.voidTransactionPayment(
        form({ entryId: paymentId, reason: "[UJI] tercatat dua kali" }),
      );
      assert.equal(result.ok, true, result.message);
      assert.match(result.message, /Pembayaran dibatalkan/);
    }
    const voided = (
      await pool.query("select status, notes from transaction_financial_entries where id=$1", [paymentId])
    ).rows[0];
    assert.deepEqual(voided, { status: "voided", notes: "[UJI] tercatat dua kali" }, "kept, with its reason");
    assert.equal((await state()).payment_status, "awaiting_payment", "nothing received any more");
    assert.equal(
      (
        await pool.query(
          "select count(*)::int n from audit_logs where entity_id=$1 and action='transaction.payment_voided'",
          [transactionId],
        )
      ).rows[0].n,
      1,
    );
    {
      const result = await actions.voidTransactionPayment(form({ entryId: paymentId, reason: "[UJI] sekali lagi" }));
      assert.equal(result.ok, false, result.message);
      assert.match(result.message, /sudah dibatalkan atau tidak ditemukan/);
    }
    await assert.rejects(
      actions.verifyTransactionPayment(form({ entryId: paymentId })),
      /sudah diverifikasi atau tidak ditemukan/,
      "a voided payment can no longer be verified",
    );

    // Cancelling the last invoice archives its PDF and sends the order back to the PO stage.
    {
      const result = await workflow.cancelInvoice(form({ invoiceId: dp, reason: "[UJI] DP diganti" }));
      assert.equal(result.ok, true, result.message);
      assert.match(result.message, /Invoice dibatalkan/);
    }
    assert.equal(await invoiceStatus(dp), "cancelled");
    assert.equal(
      (await pool.query("select status from transaction_documents where id=$1", [dpDocument])).rows[0].status,
      "cancelled",
      "the PDF stays but can no longer be sent or reissued",
    );
    assert.deepEqual(await state(), { payment_status: "awaiting_invoice", commercial_status: "po_received" });
  } finally {
    try {
      await pool.query("delete from audit_logs where entity_id=$1", [transactionId]);
      await pool.query("delete from business_transactions where id=$1 and data_class='test'", [transactionId]);
      await pool.query("delete from customers where id=$1 and code=$2", [customerId, `QA-${customerId.slice(0, 8)}`]);
    } finally {
      await pool.end();
    }
  }
});
