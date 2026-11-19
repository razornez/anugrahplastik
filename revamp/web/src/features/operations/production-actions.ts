"use server";

import { and, eq, inArray, ne, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { getSession } from "@/lib/auth/session";
import { getDatabase } from "@/lib/database/client";
import {
  auditLogs,
  businessTransactions,
  productionBatches,
  shipmentLines,
  shipments,
  transactionLines,
} from "@/lib/database/schema";
import { quantityMillis } from "./invoice-math";

type Database = NonNullable<ReturnType<typeof getDatabase>>;
type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];

const quantitySchema = z
  .string()
  .trim()
  .regex(/^\d{1,9}(?:\.\d{1,3})?$/, "Jumlah harus berupa angka positif, maksimal 3 angka di belakang koma.")
  .refine((value) => quantityMillis(value) > BigInt(0), "Jumlah harus lebih dari nol.");

function field(formData: FormData, name: string) {
  return String(formData.get(name) ?? "").trim();
}

function productionPath(id: string, notice: string) {
  return `/admin/transactions/${id}?${new URLSearchParams({ step: "production", notice }).toString()}`;
}

async function administrator() {
  const user = await getSession();
  if (!user || user.role !== "admin") throw new Error("Tindakan ini memerlukan administrator.");
  return user;
}

function database() {
  const db = getDatabase();
  if (!db) throw new Error("Database belum terhubung.");
  return db;
}

/** Locks the job and refuses closed or cancelled ones, mirroring every other transaction mutation. */
async function lockOpenTransaction(tx: Tx, transactionId: string) {
  await tx.execute(sql`select id from business_transactions where id = ${transactionId} for update`);
  const [header] = await tx
    .select({
      referenceNo: businessTransactions.referenceNo,
      fulfilmentStatus: businessTransactions.fulfilmentStatus,
      cancelledAt: businessTransactions.cancelledAt,
    })
    .from(businessTransactions)
    .where(eq(businessTransactions.id, transactionId));
  if (!header || header.cancelledAt || header.fulfilmentStatus === "completed")
    throw new Error("Transaksi sudah ditutup atau tidak tersedia.");
  return header;
}

async function lockedRow(tx: Tx, rowId: string) {
  const [row] = await tx
    .select({ transactionId: productionBatches.transactionId })
    .from(productionBatches)
    .where(eq(productionBatches.id, rowId));
  if (!row) throw new Error("Baris produksi tidak ditemukan.");
  await lockOpenTransaction(tx, row.transactionId);
  const [current] = await tx.select().from(productionBatches).where(eq(productionBatches.id, rowId));
  if (!current || current.status === "cancelled") throw new Error("Baris produksi sudah dihapus.");
  return current;
}

/**
 * Finished production is the stock that shipments draw from. A row may only lose finished
 * quantity when what remains still covers every quantity already planned or sent.
 */
async function assertShipmentsStillCovered(
  tx: Tx,
  input: { transactionId: string; lineId: string | null; rowId: string; finishedAfter: string | null },
) {
  if (!input.lineId) return;
  const rows = await tx
    .select({ id: productionBatches.id, completedQuantity: productionBatches.completedQuantity })
    .from(productionBatches)
    .where(
      and(
        eq(productionBatches.transactionId, input.transactionId),
        eq(productionBatches.transactionLineId, input.lineId),
        eq(productionBatches.kind, "production"),
        eq(productionBatches.status, "completed"),
        ne(productionBatches.id, input.rowId),
      ),
    );
  const produced =
    rows.reduce((total, row) => total + quantityMillis(row.completedQuantity ?? "0"), BigInt(0)) +
    (input.finishedAfter ? quantityMillis(input.finishedAfter) : BigInt(0));
  const allocations = await tx
    .select({ quantity: shipmentLines.quantity, accepted: shipmentLines.acceptedQuantity, status: shipments.status })
    .from(shipmentLines)
    .innerJoin(shipments, eq(shipments.id, shipmentLines.shipmentId))
    .where(and(eq(shipments.transactionId, input.transactionId), eq(shipmentLines.transactionLineId, input.lineId)));
  const allocated = allocations.reduce(
    (total, item) =>
      total +
      quantityMillis(
        item.status === "received" || item.status === "received_partial"
          ? (item.accepted ?? item.quantity)
          : item.quantity,
      ),
    BigInt(0),
  );
  if (allocated > produced)
    throw new Error("Barang hasil produksi ini sudah dipakai di surat jalan. Ubah atau hapus pengirimannya dahulu.");
}

/** Production starts the moment the first row exists; there is no separate release step. */
async function markProductionStarted(tx: Tx, transactionId: string) {
  await tx
    .update(businessTransactions)
    .set({ fulfilmentStatus: "production", updatedAt: new Date() })
    .where(
      and(
        eq(businessTransactions.id, transactionId),
        inArray(businessTransactions.fulfilmentStatus, ["not_released", "released", "sample"]),
      ),
    );
}

async function nextBatchNumbers(tx: Tx, transactionId: string, referenceNo: string, count: number) {
  // Rows are soft-deleted, so the running count never reuses a number.
  const [existing] = await tx
    .select({ total: sql<number>`count(*)` })
    .from(productionBatches)
    .where(eq(productionBatches.transactionId, transactionId));
  const start = Number(existing?.total ?? 0) + 1;
  return Array.from({ length: count }, (_, index) => `${referenceNo}-PRD-${String(start + index).padStart(2, "0")}`);
}

/** Creates one production row per quotation item that has none yet, using the quoted quantity. */
async function createMissingRows(tx: Tx, transactionId: string, actorId: string, auditAction: string) {
  const header = await lockOpenTransaction(tx, transactionId);
  const lines = await tx
    .select({ id: transactionLines.id, quantity: transactionLines.quantity })
    .from(transactionLines)
    .where(eq(transactionLines.transactionId, transactionId))
    .orderBy(transactionLines.sortOrder);
  if (!lines.length) return { created: 0, noLines: true };
  const covered = await tx
    .select({ lineId: productionBatches.transactionLineId })
    .from(productionBatches)
    .where(
      and(
        eq(productionBatches.transactionId, transactionId),
        eq(productionBatches.kind, "production"),
        ne(productionBatches.status, "cancelled"),
      ),
    );
  const missing = lines.filter((line) => !covered.some((row) => row.lineId === line.id));
  if (!missing.length) return { created: 0, noLines: false };
  const numbers = await nextBatchNumbers(tx, transactionId, header.referenceNo, missing.length);
  await tx.insert(productionBatches).values(
    missing.map((line, index) => ({
      transactionId,
      transactionLineId: line.id,
      batchNo: numbers[index],
      kind: "production",
      plannedQuantity: line.quantity,
    })),
  );
  await markProductionStarted(tx, transactionId);
  await tx.insert(auditLogs).values({
    actorId,
    action: auditAction,
    entityType: "transaction",
    entityId: transactionId,
    metadata: { count: missing.length },
  });
  return { created: missing.length, noLines: false };
}

/** Button for rows added to the quotation later: pulls every item that still has no production row. */
export async function pullProductionRowsFromQuotation(formData: FormData) {
  const user = await administrator();
  const transactionId = z.string().uuid().parse(field(formData, "transactionId"));
  const result = await database().transaction((tx) =>
    createMissingRows(tx, transactionId, user.id, "transaction.production_rows_pulled"),
  );
  if (result.noLines) throw new Error("Simpan rincian penawaran sebelum mengisi tabel produksi.");
  revalidatePath(`/admin/transactions/${transactionId}`);
  redirect(productionPath(transactionId, result.created ? "production-pulled" : "production-up-to-date"));
}

/**
 * Fills an empty production table from the quotation when the production step is opened, so nobody has to
 * press a button first. It runs whenever the job has no active production row (deleted rows do not count),
 * so the table is never left empty while the quotation has items. Deleting one row among several is kept.
 * Returns how many rows it created.
 */
export async function autofillProductionRows(transactionId: string) {
  const user = await administrator();
  const id = z.string().uuid().parse(transactionId);
  const created = await database().transaction(async (tx) => {
    const [existing] = await tx
      .select({ total: sql<number>`count(*)` })
      .from(productionBatches)
      .where(and(eq(productionBatches.transactionId, id), ne(productionBatches.status, "cancelled")));
    if (Number(existing?.total ?? 0) > 0) return 0;
    return (await createMissingRows(tx, id, user.id, "transaction.production_rows_autofilled")).created;
  });
  return created;
}

/** Adds another row for an item, e.g. when one order is produced in two runs. */
export async function addProductionRow(formData: FormData) {
  const user = await administrator();
  const input = z
    .object({ transactionId: z.string().uuid(), lineId: z.string().uuid(), quantity: quantitySchema })
    .parse({
      transactionId: field(formData, "transactionId"),
      lineId: field(formData, "lineId"),
      quantity: field(formData, "quantity"),
    });
  await database().transaction(async (tx) => {
    const header = await lockOpenTransaction(tx, input.transactionId);
    const [line] = await tx
      .select({ id: transactionLines.id })
      .from(transactionLines)
      .where(and(eq(transactionLines.id, input.lineId), eq(transactionLines.transactionId, input.transactionId)));
    if (!line) throw new Error("Item penawaran tidak termasuk transaksi ini.");
    const [batchNo] = await nextBatchNumbers(tx, input.transactionId, header.referenceNo, 1);
    const [row] = await tx
      .insert(productionBatches)
      .values({
        transactionId: input.transactionId,
        transactionLineId: line.id,
        batchNo,
        kind: "production",
        plannedQuantity: input.quantity,
      })
      .returning({ id: productionBatches.id });
    await markProductionStarted(tx, input.transactionId);
    await tx.insert(auditLogs).values({
      actorId: user.id,
      action: "transaction.production_row_added",
      entityType: "transaction",
      entityId: input.transactionId,
      metadata: { rowId: row.id, lineId: line.id, quantity: input.quantity },
    });
  });
  revalidatePath(`/admin/transactions/${input.transactionId}`);
  redirect(productionPath(input.transactionId, "production-saved"));
}

/** Edits quantity and the production result. A finished row keeps its finished quantity equal to the row. */
export async function saveProductionRow(formData: FormData) {
  const user = await administrator();
  const input = z
    .object({
      rowId: z.string().uuid(),
      quantity: quantitySchema,
      resultNote: z.string().trim().max(500, "Hasil produksi maksimal 500 karakter."),
    })
    .parse({
      rowId: field(formData, "rowId"),
      quantity: field(formData, "quantity"),
      resultNote: field(formData, "resultNote"),
    });
  const transactionId = await database().transaction(async (tx) => {
    const row = await lockedRow(tx, input.rowId);
    const finished = row.status === "completed";
    if (finished)
      await assertShipmentsStillCovered(tx, {
        transactionId: row.transactionId,
        lineId: row.transactionLineId,
        rowId: row.id,
        finishedAfter: input.quantity,
      });
    await tx
      .update(productionBatches)
      .set({
        plannedQuantity: input.quantity,
        ...(finished ? { completedQuantity: input.quantity } : {}),
        resultNote: input.resultNote || null,
        updatedAt: new Date(),
      })
      .where(eq(productionBatches.id, row.id));
    await tx.insert(auditLogs).values({
      actorId: user.id,
      action: "transaction.production_row_updated",
      entityType: "transaction",
      entityId: row.transactionId,
      metadata: { rowId: row.id, previousQuantity: row.plannedQuantity, quantity: input.quantity },
    });
    return row.transactionId;
  });
  revalidatePath(`/admin/transactions/${transactionId}`);
  redirect(productionPath(transactionId, "production-saved"));
}

/** Toggles a row between done and not done; both directions are allowed. */
export async function toggleProductionDone(formData: FormData) {
  const user = await administrator();
  const rowId = z.string().uuid().parse(field(formData, "rowId"));
  const result = await database().transaction(async (tx) => {
    const row = await lockedRow(tx, rowId);
    const done = row.status !== "completed";
    if (done) {
      if (!row.plannedQuantity || quantityMillis(row.plannedQuantity) <= BigInt(0))
        throw new Error("Isi jumlah produksi sebelum menandai selesai.");
      await tx
        .update(productionBatches)
        .set({
          status: "completed",
          completedQuantity: row.plannedQuantity,
          completedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(productionBatches.id, row.id));
      await markProductionStarted(tx, row.transactionId);
    } else {
      await assertShipmentsStillCovered(tx, {
        transactionId: row.transactionId,
        lineId: row.transactionLineId,
        rowId: row.id,
        finishedAfter: null,
      });
      await tx
        .update(productionBatches)
        .set({ status: "planned", completedQuantity: null, completedAt: null, updatedAt: new Date() })
        .where(eq(productionBatches.id, row.id));
    }
    await tx.insert(auditLogs).values({
      actorId: user.id,
      action: done ? "transaction.production_row_done" : "transaction.production_row_reopened",
      entityType: "transaction",
      entityId: row.transactionId,
      metadata: { rowId: row.id, quantity: row.plannedQuantity },
    });
    return { transactionId: row.transactionId, done };
  });
  revalidatePath(`/admin/transactions/${result.transactionId}`);
  redirect(productionPath(result.transactionId, result.done ? "production-done" : "production-reopened"));
}

/** Removes a row from the table. It is kept as cancelled so the audit trail and numbering stay intact. */
export async function deleteProductionRow(formData: FormData) {
  const user = await administrator();
  const rowId = z.string().uuid().parse(field(formData, "rowId"));
  const transactionId = await database().transaction(async (tx) => {
    const row = await lockedRow(tx, rowId);
    if (row.status === "completed")
      await assertShipmentsStillCovered(tx, {
        transactionId: row.transactionId,
        lineId: row.transactionLineId,
        rowId: row.id,
        finishedAfter: null,
      });
    await tx
      .update(productionBatches)
      .set({ status: "cancelled", updatedAt: new Date() })
      .where(eq(productionBatches.id, row.id));
    await tx.insert(auditLogs).values({
      actorId: user.id,
      action: "transaction.production_row_deleted",
      entityType: "transaction",
      entityId: row.transactionId,
      metadata: { rowId: row.id, batchNo: row.batchNo, status: row.status, quantity: row.plannedQuantity },
    });
    return row.transactionId;
  });
  revalidatePath(`/admin/transactions/${transactionId}`);
  redirect(productionPath(transactionId, "production-deleted"));
}
