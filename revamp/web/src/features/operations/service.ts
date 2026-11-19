import { and, asc, count, desc, eq, getTableColumns, ilike, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import {
  auditLogs,
  businessTransactions,
  csEmails,
  customerContacts,
  customers,
  deliveryNumberCounters,
  materials,
  moulds,
  productDesignFiles,
  products,
  productionBatches,
  shipments,
  shipmentLines,
  suppliers,
  transactionDocuments,
  transactionFinancialEntries,
  transactionInvoices,
  transactionLines,
  users,
} from "@/lib/database/schema";
import { getDatabase } from "@/lib/database/client";
import { decodeTimeCursor, encodeTimeCursor } from "@/lib/pagination/cursor";
import { calculateQuote } from "./quote-math";
import { formatCustomerAddress, type TransactionCustomerSnapshot } from "./customer-profile";
import { transactionWorkspace } from "./transaction-workspace";
import { formatDeliveryNumber } from "./delivery-note";
import { localQaRendererEnabled } from "./docgen-policy";
import { jakartaYear } from "./quotation-letter";

export const masterKinds = ["customers", "suppliers", "materials", "products", "moulds", "designs"] as const;
export type MasterKind = (typeof masterKinds)[number];
export type DirectoryQuery = {
  query?: string;
  status?: string;
  format?: string;
  materialId?: string;
  order?: "newest" | "oldest";
  cursor?: string;
  direction?: "next" | "previous";
};
export type DirectoryRow = {
  id: string;
  code: string;
  title: string;
  detail: string;
  status: string;
  createdAt: Date;
  description?: string | null;
  materialName?: string | null;
  thumbnailStoragePath?: string | null;
  origin?: string;
  fileKind?: string;
  format?: string;
  version?: number;
  updatedAt?: Date;
  productId?: string | null;
  mouldId?: string | null;
  customerId?: string | null;
  transactionId?: string | null;
  materialId?: string | null;
};

function money(value: string | number | null) {
  return Number(value ?? 0);
}

export async function getOperationsOverview() {
  const database = getDatabase();
  if (!database) return null;
  const [customersTotal, suppliersTotal, materialsTotal, productsTotal, mouldsTotal, designsTotal] = await Promise.all([
    database.select({ total: sql<number>`count(*)` }).from(customers),
    database.select({ total: sql<number>`count(*)` }).from(suppliers),
    database.select({ total: sql<number>`count(*)` }).from(materials),
    database.select({ total: sql<number>`count(*)` }).from(products),
    database.select({ total: sql<number>`count(*)` }).from(moulds),
    database.select({ total: sql<number>`count(*)` }).from(productDesignFiles),
  ]);
  return {
    counts: {
      customers: Number(customersTotal[0]?.total ?? 0),
      suppliers: Number(suppliersTotal[0]?.total ?? 0),
      materials: Number(materialsTotal[0]?.total ?? 0),
      products: Number(productsTotal[0]?.total ?? 0),
      moulds: Number(mouldsTotal[0]?.total ?? 0),
      designs: Number(designsTotal[0]?.total ?? 0),
    },
  };
}

export async function getMasterDirectory() {
  const database = getDatabase();
  if (!database) return null;
  const [customerRows, supplierRows, materialRows, productRows, mouldRows, designRows] = await Promise.all([
    database.select().from(customers).orderBy(desc(customers.updatedAt)).limit(30),
    database.select().from(suppliers).orderBy(desc(suppliers.updatedAt)).limit(30),
    database.select().from(materials).orderBy(desc(materials.updatedAt)).limit(30),
    database
      .select({ ...getTableColumns(products), materialName: materials.name })
      .from(products)
      .leftJoin(materials, eq(materials.id, products.defaultMaterialId))
      .orderBy(desc(products.updatedAt))
      .limit(30),
    database
      .select({ ...getTableColumns(moulds), productName: products.name })
      .from(moulds)
      .leftJoin(products, eq(products.id, moulds.productId))
      .orderBy(desc(moulds.updatedAt))
      .limit(30),
    database
      .select({
        id: productDesignFiles.id,
        originalName: productDesignFiles.originalName,
        format: productDesignFiles.format,
        byteSize: productDesignFiles.byteSize,
        origin: productDesignFiles.origin,
        fileKind: productDesignFiles.fileKind,
        createdAt: productDesignFiles.createdAt,
        productName: products.name,
        customerName: customers.displayName,
      })
      .from(productDesignFiles)
      .leftJoin(products, eq(products.id, productDesignFiles.productId))
      .leftJoin(customers, eq(customers.id, productDesignFiles.customerId))
      .orderBy(desc(productDesignFiles.createdAt))
      .limit(30),
  ]);
  return { customerRows, supplierRows, materialRows, productRows, mouldRows, designRows };
}

export async function getMasterDirectoryPage(kind: MasterKind, query: DirectoryQuery) {
  const database = getDatabase();
  if (!database) return null;
  const term = query.query?.trim().slice(0, 120) ?? "";
  const status = query.status?.trim().slice(0, 40) ?? "";
  const cursor = decodeTimeCursor(query.cursor);
  const backwards = query.direction === "previous";
  const newestFirst = query.order !== "oldest";
  const cursorDate = cursor ? new Date(cursor.createdAt) : null;
  const cursorId = cursor?.id ?? "";
  const ascending = newestFirst ? backwards : !backwards;
  const cursorWhere = (createdAt: AnyPgColumn, id: AnyPgColumn) =>
    cursorDate
      ? ascending
        ? or(sql`${createdAt} > ${cursorDate}`, and(eq(createdAt, cursorDate), sql`${id} > ${cursorId}`))
        : or(sql`${createdAt} < ${cursorDate}`, and(eq(createdAt, cursorDate), sql`${id} < ${cursorId}`))
      : undefined;
  const ordering = (createdAt: AnyPgColumn, id: AnyPgColumn) =>
    ascending ? [asc(createdAt), asc(id)] : [desc(createdAt), desc(id)];

  let rows: DirectoryRow[];
  if (kind === "customers") {
    rows = await database
      .select({
        id: customers.id,
        code: customers.code,
        title: customers.displayName,
        detail: sql<string>`coalesce(${customers.phone}, ${customers.email}, 'Kontak belum diisi')`,
        status: customers.status,
        createdAt: customers.createdAt,
      })
      .from(customers)
      .where(
        and(
          status ? eq(customers.status, status) : undefined,
          term ? or(ilike(customers.displayName, `%${term}%`), ilike(customers.code, `%${term}%`)) : undefined,
          cursorWhere(customers.createdAt, customers.id),
        ),
      )
      .orderBy(...ordering(customers.createdAt, customers.id))
      .limit(26);
  } else if (kind === "suppliers") {
    rows = await database
      .select({
        id: suppliers.id,
        code: suppliers.code,
        title: suppliers.name,
        detail: sql<string>`coalesce(${suppliers.contactName}, ${suppliers.phone}, 'Kontak belum diisi')`,
        status: suppliers.status,
        createdAt: suppliers.createdAt,
      })
      .from(suppliers)
      .where(
        and(
          status ? eq(suppliers.status, status) : undefined,
          term ? or(ilike(suppliers.name, `%${term}%`), ilike(suppliers.code, `%${term}%`)) : undefined,
          cursorWhere(suppliers.createdAt, suppliers.id),
        ),
      )
      .orderBy(...ordering(suppliers.createdAt, suppliers.id))
      .limit(26);
  } else if (kind === "materials") {
    rows = await database
      .select({
        id: materials.id,
        code: materials.code,
        title: materials.name,
        detail: sql<string>`concat_ws(' · ', ${materials.polymerFamily}, ${materials.grade})`,
        status: materials.status,
        createdAt: materials.createdAt,
      })
      .from(materials)
      .where(
        and(
          status ? eq(materials.status, status) : undefined,
          term ? or(ilike(materials.name, `%${term}%`), ilike(materials.code, `%${term}%`)) : undefined,
          cursorWhere(materials.createdAt, materials.id),
        ),
      )
      .orderBy(...ordering(materials.createdAt, materials.id))
      .limit(26);
  } else if (kind === "products") {
    rows = await database
      .select({
        id: products.id,
        code: products.sku,
        title: products.name,
        detail: sql<string>`coalesce(${products.unitWeightGrams}::text || ' gram / ' || ${products.unit}, 'Berat belum diisi')`,
        status: products.status,
        createdAt: products.createdAt,
      })
      .from(products)
      .where(
        and(
          status ? eq(products.status, status) : undefined,
          term ? or(ilike(products.name, `%${term}%`), ilike(products.sku, `%${term}%`)) : undefined,
          cursorWhere(products.createdAt, products.id),
        ),
      )
      .orderBy(...ordering(products.createdAt, products.id))
      .limit(26);
  } else if (kind === "moulds") {
    rows = await database
      .select({
        id: moulds.id,
        code: moulds.code,
        title: moulds.name,
        detail: sql<string>`coalesce(${moulds.cavityCount}::text || ' cavity', 'Cavity belum diisi')`,
        status: moulds.status,
        createdAt: moulds.createdAt,
      })
      .from(moulds)
      .where(
        and(
          status ? eq(moulds.status, status) : undefined,
          term ? or(ilike(moulds.name, `%${term}%`), ilike(moulds.code, `%${term}%`)) : undefined,
          cursorWhere(moulds.createdAt, moulds.id),
        ),
      )
      .orderBy(...ordering(moulds.createdAt, moulds.id))
      .limit(26);
  } else {
    rows = await database
      .select({
        id: productDesignFiles.id,
        code: sql<string>`upper(${productDesignFiles.format})`,
        title: productDesignFiles.originalName,
        detail: sql<string>`concat_ws(' · ', ${products.name}, ${moulds.name}, ${customers.displayName}, ${businessTransactions.referenceNo})`,
        description: productDesignFiles.description,
        materialName: materials.name,
        thumbnailStoragePath: productDesignFiles.thumbnailStoragePath,
        status: productDesignFiles.origin,
        origin: productDesignFiles.origin,
        fileKind: productDesignFiles.fileKind,
        format: productDesignFiles.format,
        version: productDesignFiles.version,
        updatedAt: productDesignFiles.updatedAt,
        productId: productDesignFiles.productId,
        mouldId: productDesignFiles.mouldId,
        customerId: productDesignFiles.customerId,
        transactionId: productDesignFiles.transactionId,
        materialId: productDesignFiles.materialId,
        createdAt: productDesignFiles.createdAt,
      })
      .from(productDesignFiles)
      .leftJoin(products, eq(products.id, productDesignFiles.productId))
      .leftJoin(moulds, eq(moulds.id, productDesignFiles.mouldId))
      .leftJoin(customers, eq(customers.id, productDesignFiles.customerId))
      .leftJoin(businessTransactions, eq(businessTransactions.id, productDesignFiles.transactionId))
      .leftJoin(materials, eq(materials.id, productDesignFiles.materialId))
      .where(
        and(
          status ? eq(productDesignFiles.origin, status) : undefined,
          query.format ? eq(productDesignFiles.format, query.format) : undefined,
          query.materialId ? eq(productDesignFiles.materialId, query.materialId) : undefined,
          term ? ilike(productDesignFiles.originalName, `%${term}%`) : undefined,
          cursorWhere(productDesignFiles.createdAt, productDesignFiles.id),
        ),
      )
      .orderBy(...ordering(productDesignFiles.createdAt, productDesignFiles.id))
      .limit(26);
  }

  const hasAdjacent = rows.length > 25;
  const pageRows = rows.slice(0, 25);
  const visible = backwards ? [...pageRows].reverse() : pageRows;
  return {
    rows: visible,
    nextCursor: visible.length ? encodeTimeCursor(visible.at(-1)!) : null,
    previousCursor: visible.length ? encodeTimeCursor(visible[0]) : null,
    hasNext: backwards ? Boolean(query.cursor) : hasAdjacent,
    hasPrevious: backwards ? hasAdjacent : Boolean(query.cursor),
  };
}

export async function getActiveCustomerCount() {
  const database = getDatabase();
  if (!database) return 0;
  const [result] = await database
    .select({ total: count() })
    .from(customers)
    .where(
      localQaRendererEnabled()
        ? and(eq(customers.status, "active"), ilike(customers.email, "%@example.invalid"))
        : eq(customers.status, "active"),
    );
  return Number(result?.total ?? 0);
}

export async function getDesignUploadOptions() {
  const database = getDatabase();
  if (!database) return { links: [], customers: [], materials: [] };
  const [customerRows, productRows, mouldRows, transactionRows, materialRows] = await Promise.all([
    database
      .select({ id: customers.id, code: customers.code, name: customers.displayName })
      .from(customers)
      .where(eq(customers.status, "active"))
      .orderBy(customers.displayName)
      .limit(200),
    database
      .select({ id: products.id, code: products.sku, name: products.name })
      .from(products)
      .where(eq(products.status, "active"))
      .orderBy(products.name)
      .limit(200),
    database
      .select({ id: moulds.id, code: moulds.code, name: moulds.name })
      .from(moulds)
      .where(eq(moulds.status, "active"))
      .orderBy(moulds.name)
      .limit(200),
    database
      .select({ id: businessTransactions.id, code: businessTransactions.referenceNo, name: businessTransactions.title })
      .from(businessTransactions)
      .orderBy(desc(businessTransactions.updatedAt))
      .limit(200),
    database
      .select({ id: materials.id, code: materials.code, name: materials.name, family: materials.polymerFamily })
      .from(materials)
      .where(eq(materials.status, "active"))
      .orderBy(materials.name)
      .limit(200),
  ]);
  return {
    links: [
      ...productRows.map((item) => ({
        id: item.id,
        type: "product" as const,
        label: `${item.name} · ${item.code}, Barang`,
      })),
      ...customerRows.map((item) => ({
        id: item.id,
        type: "customer" as const,
        label: `${item.name} · ${item.code}, Customer`,
      })),
      ...mouldRows.map((item) => ({
        id: item.id,
        type: "mould" as const,
        label: `${item.name} · ${item.code}, Mould`,
      })),
      ...transactionRows.map((item) => ({
        id: item.id,
        type: "transaction" as const,
        label: `${item.name} · ${item.code}, Transaksi`,
      })),
    ],
    customers: customerRows.map((item) => ({ id: item.id, label: `${item.name} · ${item.code}` })),
    materials: materialRows.map((item) => ({ id: item.id, label: `${item.name} · ${item.family}` })),
  };
}

export async function getTransactionPage(
  query: {
    search?: string;
    status?: string;
    payment?: string;
    fulfilment?: string;
    cursor?: string;
    direction?: "next" | "previous";
    archived?: boolean;
  } = {},
) {
  const startedAt = performance.now();
  const database = getDatabase();
  if (!database) return null;
  const cursor = decodeTimeCursor(query.cursor);
  const cursorDate = cursor ? new Date(cursor.createdAt) : null;
  const cursorId = cursor?.id ?? "";
  const backwards = query.direction === "previous";
  // JavaScript Date/cursor precision is milliseconds; use the same precision in SQL.
  const updatedClock = sql`date_trunc('milliseconds', ${businessTransactions.updatedAt})`;
  const conditions = and(
    eq(businessTransactions.dataClass, "production"),
    query.archived ? isNotNull(businessTransactions.archivedAt) : isNull(businessTransactions.archivedAt),
    query.status ? eq(businessTransactions.commercialStatus, query.status) : undefined,
    query.payment ? eq(businessTransactions.paymentStatus, query.payment) : undefined,
    query.fulfilment ? eq(businessTransactions.fulfilmentStatus, query.fulfilment) : undefined,
    query.search
      ? or(
          ilike(businessTransactions.title, `%${query.search.slice(0, 120)}%`),
          ilike(businessTransactions.referenceNo, `%${query.search.slice(0, 120)}%`),
          ilike(customers.displayName, `%${query.search.slice(0, 120)}%`),
        )
      : undefined,
    cursorDate
      ? backwards
        ? or(
            sql`${updatedClock} > ${cursorDate}`,
            and(sql`${updatedClock} = ${cursorDate}`, sql`${businessTransactions.id} > ${cursorId}`),
          )
        : or(
            sql`${updatedClock} < ${cursorDate}`,
            and(sql`${updatedClock} = ${cursorDate}`, sql`${businessTransactions.id} < ${cursorId}`),
          )
      : undefined,
  );
  const loaded = await database
    .select({
      id: businessTransactions.id,
      customerId: businessTransactions.customerId,
      ownerId: businessTransactions.ownerId,
      referenceNo: businessTransactions.referenceNo,
      quotationNo: businessTransactions.quotationNo,
      quoteLetter: businessTransactions.quoteLetter,
      title: businessTransactions.title,
      archivedAt: businessTransactions.archivedAt,
      dataClass: businessTransactions.dataClass,
      commercialStatus: businessTransactions.commercialStatus,
      paymentStatus: businessTransactions.paymentStatus,
      fulfilmentStatus: businessTransactions.fulfilmentStatus,
      updatedAt: businessTransactions.updatedAt,
      customerName: customers.displayName,
      customerBillingAddress: customers.billingAddress,
      ownerName: users.name,
    })
    .from(businessTransactions)
    .innerJoin(customers, eq(customers.id, businessTransactions.customerId))
    .leftJoin(users, eq(users.id, businessTransactions.ownerId))
    .where(conditions)
    .orderBy(
      ...(backwards
        ? [asc(updatedClock), asc(businessTransactions.id)]
        : [desc(updatedClock), desc(businessTransactions.id)]),
    )
    .limit(26);
  const hasAdjacent = loaded.length > 25;
  const rows = backwards ? loaded.slice(0, 25).reverse() : loaded.slice(0, 25);
  const ids = rows.map((row) => row.id);
  // Fixed-size grouped reads for one page, never load a full detail per row.
  const [lines, invoices, entries, documents, batches, deliveries] = ids.length
    ? await Promise.all([
        database
          .select()
          .from(transactionLines)
          .where(inArray(transactionLines.transactionId, ids))
          .orderBy(asc(transactionLines.sortOrder)),
        database
          .select({
            transactionId: transactionInvoices.transactionId,
            status: transactionInvoices.status,
            amount: sql<string>`case when min(${transactionInvoices.amount}) >= 0 then sum(${transactionInvoices.amount})::text else 'review' end`,
            count: sql<number>`count(*)::int`,
          })
          .from(transactionInvoices)
          .where(inArray(transactionInvoices.transactionId, ids))
          .groupBy(transactionInvoices.transactionId, transactionInvoices.status),
        database
          .select({
            transactionId: transactionFinancialEntries.transactionId,
            status: transactionFinancialEntries.status,
            direction: transactionFinancialEntries.direction,
            kind: transactionFinancialEntries.kind,
            amount: sql<string>`case when min(${transactionFinancialEntries.amount}) >= 0 then sum(${transactionFinancialEntries.amount})::text else 'review' end`,
          })
          .from(transactionFinancialEntries)
          .where(inArray(transactionFinancialEntries.transactionId, ids))
          .groupBy(
            transactionFinancialEntries.transactionId,
            transactionFinancialEntries.status,
            transactionFinancialEntries.direction,
            transactionFinancialEntries.kind,
          ),
        database
          .select({
            transactionId: transactionDocuments.transactionId,
            type: transactionDocuments.type,
            status: transactionDocuments.status,
            version: transactionDocuments.version,
            payload: transactionDocuments.payload,
          })
          .from(transactionDocuments)
          .where(
            and(
              inArray(transactionDocuments.transactionId, ids),
              inArray(transactionDocuments.type, ["quotation", "purchase_order"]),
            ),
          ),
        database
          .select({
            transactionId: productionBatches.transactionId,
            status: productionBatches.status,
            kind: productionBatches.kind,
            plannedQuantity: productionBatches.plannedQuantity,
            completedQuantity: productionBatches.completedQuantity,
          })
          .from(productionBatches)
          .where(inArray(productionBatches.transactionId, ids)),
        database
          .select({ transactionId: shipments.transactionId, status: shipments.status })
          .from(shipments)
          .where(inArray(shipments.transactionId, ids)),
      ])
    : [[], [], [], [], [], []];
  const grouped = <T extends { transactionId: string }>(items: T[]) => {
    const result = new Map<string, T[]>();
    for (const item of items) {
      const group = result.get(item.transactionId);
      if (group) group.push(item);
      else result.set(item.transactionId, [item]);
    }
    return result;
  };
  const groupedLines = grouped(lines),
    groupedInvoices = grouped(invoices),
    groupedEntries = grouped(entries),
    groupedDocuments = grouped(documents),
    groupedBatches = grouped(batches),
    groupedDeliveries = grouped(deliveries);
  const durationMs = Math.round(performance.now() - startedAt);
  if (durationMs >= 250) console.info("[transactions.list] query_duration_ms", durationMs);
  return {
    rows: rows.map((row) => ({
      ...row,
      workspace: transactionWorkspace({
        header: row,
        lines: groupedLines.get(row.id) ?? [],
        invoices: groupedInvoices.get(row.id) ?? [],
        entries: groupedEntries.get(row.id) ?? [],
        documents: groupedDocuments.get(row.id) ?? [],
        batches: groupedBatches.get(row.id) ?? [],
        shipments: groupedDeliveries.get(row.id) ?? [],
      }),
    })),
    hasNext: backwards ? Boolean(query.cursor) : hasAdjacent,
    hasPrevious: backwards ? hasAdjacent : Boolean(query.cursor),
    nextCursor: rows.length ? encodeTimeCursor({ id: rows.at(-1)!.id, createdAt: rows.at(-1)!.updatedAt }) : null,
    previousCursor: rows.length ? encodeTimeCursor({ id: rows[0].id, createdAt: rows[0].updatedAt }) : null,
  };
}

export async function getDesignFile(id: string) {
  const database = getDatabase();
  if (!database) return null;
  const [file] = await database
    .select({
      id: productDesignFiles.id,
      originalName: productDesignFiles.originalName,
      format: productDesignFiles.format,
      byteSize: productDesignFiles.byteSize,
      origin: productDesignFiles.origin,
      fileKind: productDesignFiles.fileKind,
      version: productDesignFiles.version,
      checksum: productDesignFiles.checksum,
      mimeType: productDesignFiles.mimeType,
      description: productDesignFiles.description,
      productId: productDesignFiles.productId,
      mouldId: productDesignFiles.mouldId,
      customerId: productDesignFiles.customerId,
      transactionId: productDesignFiles.transactionId,
      materialId: productDesignFiles.materialId,
      materialName: materials.name,
      thumbnailStoragePath: productDesignFiles.thumbnailStoragePath,
      derivedPreviewStoragePath: productDesignFiles.derivedPreviewStoragePath,
      derivedPreviewSourceChecksum: productDesignFiles.derivedPreviewSourceChecksum,
      derivedPreviewByteSize: productDesignFiles.derivedPreviewByteSize,
      createdAt: productDesignFiles.createdAt,
      updatedAt: productDesignFiles.updatedAt,
      productName: products.name,
      mouldName: moulds.name,
      customerName: customers.displayName,
      transactionReference: businessTransactions.referenceNo,
    })
    .from(productDesignFiles)
    .leftJoin(products, eq(products.id, productDesignFiles.productId))
    .leftJoin(moulds, eq(moulds.id, productDesignFiles.mouldId))
    .leftJoin(customers, eq(customers.id, productDesignFiles.customerId))
    .leftJoin(businessTransactions, eq(businessTransactions.id, productDesignFiles.transactionId))
    .leftJoin(materials, eq(materials.id, productDesignFiles.materialId))
    .where(eq(productDesignFiles.id, id));
  return file ?? null;
}

export async function getTransactionDetail(id: string) {
  const database = getDatabase();
  if (!database) return null;
  const [rawHeader] = await database
    .select({
      id: businessTransactions.id,
      customerId: businessTransactions.customerId,
      customerSnapshot: businessTransactions.customerSnapshot,
      ownerId: businessTransactions.ownerId,
      dataClass: businessTransactions.dataClass,
      referenceNo: businessTransactions.referenceNo,
      quotationNo: businessTransactions.quotationNo,
      quoteLetter: businessTransactions.quoteLetter,
      title: businessTransactions.title,
      archivedAt: businessTransactions.archivedAt,
      commercialStatus: businessTransactions.commercialStatus,
      paymentStatus: businessTransactions.paymentStatus,
      fulfilmentStatus: businessTransactions.fulfilmentStatus,
      holdReason: businessTransactions.holdReason,
      dueAt: businessTransactions.dueAt,
      createdAt: businessTransactions.createdAt,
      updatedAt: businessTransactions.updatedAt,
      customerName: customers.displayName,
      customerLegalName: customers.legalName,
      customerEmail: customers.email,
      customerPhone: customers.phone,
      customerTaxId: customers.taxId,
      customerAddress: customers.deliveryAddress,
      customerBillingAddress: customers.billingAddress,
      ownerName: users.name,
    })
    .from(businessTransactions)
    .innerJoin(customers, eq(customers.id, businessTransactions.customerId))
    .leftJoin(users, eq(users.id, businessTransactions.ownerId))
    .where(eq(businessTransactions.id, id));
  if (!rawHeader) return null;
  const customerSnapshot =
    rawHeader.customerSnapshot && typeof rawHeader.customerSnapshot === "object"
      ? (rawHeader.customerSnapshot as TransactionCustomerSnapshot)
      : null;
  const snapshotPrimary =
    customerSnapshot?.contacts.find((contact) => contact.isPrimary) ?? customerSnapshot?.contacts[0];
  const snapshotDelivery =
    customerSnapshot?.deliveryAddresses.find((address) => address.id === customerSnapshot.selectedDeliveryAddressId) ??
    customerSnapshot?.deliveryAddresses.find((address) => address.isDefault);
  const header = {
    ...rawHeader,
    customerName: customerSnapshot?.name || rawHeader.customerName,
    customerLegalName: customerSnapshot?.name || rawHeader.customerLegalName,
    customerEmail: snapshotPrimary?.email || rawHeader.customerEmail,
    customerPhone: snapshotPrimary?.phone || rawHeader.customerPhone,
    customerTaxId: customerSnapshot?.taxId || rawHeader.customerTaxId,
    customerAddress: formatCustomerAddress(snapshotDelivery) || rawHeader.customerAddress,
    customerBillingAddress: formatCustomerAddress(customerSnapshot?.billingAddress) || rawHeader.customerBillingAddress,
  };

  const [
    lines,
    invoices,
    documents,
    entries,
    batches,
    deliveryRows,
    deliveryItems,
    relatedEmails,
    activity,
    masterContacts,
    designFiles,
  ] = await Promise.all([
    database
      .select({ ...getTableColumns(transactionLines), productName: products.name, materialName: materials.name })
      .from(transactionLines)
      .leftJoin(products, eq(products.id, transactionLines.productId))
      .leftJoin(materials, eq(materials.id, transactionLines.materialId))
      .where(eq(transactionLines.transactionId, id))
      .orderBy(transactionLines.sortOrder),
    database
      .select()
      .from(transactionInvoices)
      .where(eq(transactionInvoices.transactionId, id))
      .orderBy(desc(transactionInvoices.createdAt)),
    database
      .select()
      .from(transactionDocuments)
      .where(eq(transactionDocuments.transactionId, id))
      .orderBy(desc(transactionDocuments.createdAt)),
    database
      .select({ ...getTableColumns(transactionFinancialEntries), verifiedByName: users.name })
      .from(transactionFinancialEntries)
      .leftJoin(users, eq(users.id, transactionFinancialEntries.verifiedBy))
      .where(eq(transactionFinancialEntries.transactionId, id))
      .orderBy(desc(transactionFinancialEntries.occurredAt)),
    database
      .select({ ...getTableColumns(productionBatches), productName: products.name, mouldName: moulds.name })
      .from(productionBatches)
      .leftJoin(products, eq(products.id, productionBatches.productId))
      .leftJoin(moulds, eq(moulds.id, productionBatches.mouldId))
      .where(eq(productionBatches.transactionId, id))
      .orderBy(desc(productionBatches.createdAt)),
    database.select().from(shipments).where(eq(shipments.transactionId, id)).orderBy(desc(shipments.createdAt)),
    database
      .select({
        shipmentId: shipmentLines.shipmentId,
        lineId: transactionLines.id,
        description: transactionLines.description,
        quantity: shipmentLines.quantity,
        acceptedQuantity: shipmentLines.acceptedQuantity,
        logistics: shipmentLines.logistics,
      })
      .from(shipmentLines)
      .innerJoin(transactionLines, eq(transactionLines.id, shipmentLines.transactionLineId))
      .innerJoin(shipments, eq(shipments.id, shipmentLines.shipmentId))
      .where(eq(shipments.transactionId, id)),
    database
      .select({
        id: csEmails.id,
        subject: csEmails.subject,
        fromAddress: csEmails.fromAddress,
        receivedAt: csEmails.receivedAt,
        linkedTransactionId: csEmails.linkedTransactionId,
      })
      .from(csEmails)
      .where(
        and(
          eq(csEmails.folder, "inbox"),
          or(
            eq(csEmails.linkedTransactionId, id),
            and(
              sql`${csEmails.linkedTransactionId} is null`,
              or(
                // Email is optional for customers; never match messages with an empty sender.
                header.customerEmail?.trim() ? eq(csEmails.fromAddress, header.customerEmail) : undefined,
                ilike(csEmails.subject, `%${header.referenceNo}%`),
              ),
            ),
          ),
        ),
      )
      .orderBy(desc(csEmails.receivedAt))
      .limit(10),
    database
      .select({ ...getTableColumns(auditLogs), actorName: users.name })
      .from(auditLogs)
      .leftJoin(users, eq(users.id, auditLogs.actorId))
      .where(sql`${auditLogs.entityType} = 'transaction' and ${auditLogs.entityId} = ${id}`)
      .orderBy(desc(auditLogs.createdAt))
      .limit(30),
    database
      .select()
      .from(customerContacts)
      .where(eq(customerContacts.customerId, header.customerId))
      .orderBy(desc(customerContacts.isPrimary), customerContacts.name),
    database
      .select({
        id: productDesignFiles.id,
        originalName: productDesignFiles.originalName,
        format: productDesignFiles.format,
        version: productDesignFiles.version,
        checksum: productDesignFiles.checksum,
        thumbnailStoragePath: productDesignFiles.thumbnailStoragePath,
        derivedPreviewStoragePath: productDesignFiles.derivedPreviewStoragePath,
        derivedPreviewSourceChecksum: productDesignFiles.derivedPreviewSourceChecksum,
      })
      .from(productDesignFiles)
      .where(eq(productDesignFiles.transactionId, id))
      .orderBy(desc(productDesignFiles.createdAt)),
  ]);
  const contacts = customerSnapshot?.contacts.length
    ? customerSnapshot.contacts.map((contact, index) => ({
        id: contact.id ?? `snapshot-${index}`,
        customerId: header.customerId,
        name: contact.name,
        position: contact.position || null,
        email: contact.email || null,
        phone: contact.phone || null,
        isPrimary: contact.isPrimary,
        createdAt: header.createdAt,
        updatedAt: header.updatedAt,
      }))
    : masterContacts;
  const calculatedQuote = (() => {
    try {
      return calculateQuote(lines);
    } catch {
      return null;
    }
  })();
  const quoteSubtotal = calculatedQuote
    ? Number(calculatedQuote.subtotal)
    : lines.reduce((total, line) => total + money(line.quantity) * money(line.unitPrice), 0);
  const quoteTax = calculatedQuote
    ? Number(calculatedQuote.tax)
    : lines.reduce(
        (total, line) => total + (money(line.quantity) * money(line.unitPrice) * money(line.taxRate)) / 100,
        0,
      );
  const quotedAmount = quoteSubtotal + quoteTax;
  const workspace = transactionWorkspace({
    header,
    lines,
    invoices,
    entries,
    documents,
    batches,
    shipments: deliveryRows,
  });
  const invoiceAmount = Number(workspace.invoice ?? 0);
  const receivedAmount = Number(workspace.received ?? 0);
  const expenseAmount = entries
    .filter((entry) => entry.status === "verified" && entry.direction === "out")
    .reduce((total, entry) => total + money(entry.amount), 0);

  return {
    header,
    lines,
    invoices,
    documents,
    entries,
    batches,
    shipments: deliveryRows,
    shipmentItems: deliveryItems,
    relatedEmails,
    contacts,
    designFiles,
    activity,
    workspace,
    totals: {
      quotedAmount,
      quoteGross: calculatedQuote ? Number(calculatedQuote.gross) : quoteSubtotal,
      quoteDiscount: calculatedQuote ? Number(calculatedQuote.discount) : 0,
      quoteSubtotal,
      quoteTax,
      invoiceAmount,
      receivedAmount,
      expenseAmount,
      outstandingAmount: Number(workspace.outstanding ?? 0),
      overpaymentAmount: Number(workspace.overpayment ?? 0),
    },
  };
}

/** The next official surat jalan number, shown as a hint only; nothing is reserved until a PDF is issued. */
export async function suggestedDeliveryNumber(now = new Date()) {
  const database = getDatabase();
  if (!database) return "";
  const [counter] = await database
    .select({ lastValue: deliveryNumberCounters.lastValue })
    .from(deliveryNumberCounters)
    .where(eq(deliveryNumberCounters.referenceYear, jakartaYear(now)));
  return counter ? formatDeliveryNumber(counter.lastValue + 1, now) : "";
}
