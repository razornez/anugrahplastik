import { calculateQuote, centsText, roundDivide, type QuoteLineInput } from "./quote-math";

export type InvoiceSourceLine = QuoteLineInput & { id: string; materialName?: string | null };
export type InvoiceQuantity = { lineId: string; quantity: string };

export const moneyCents = (value: string) => {
  if (!/^\d+(?:\.\d{1,2})?$/.test(value)) throw new Error("Nominal tidak valid.");
  const [whole, fraction = ""] = value.split(".");
  return BigInt(whole) * BigInt(100) + BigInt(fraction.padEnd(2, "0") || "0");
};
const money = moneyCents;

export const quantityMillis = (value: string) => {
  if (!/^\d+(?:\.\d{1,3})?$/.test(value)) throw new Error("Jumlah barang tidak valid.");
  const [whole, fraction = ""] = value.split(".");
  return BigInt(whole) * BigInt(1000) + BigInt(fraction.padEnd(3, "0") || "0");
};
const quantity = quantityMillis;

const quantityText = (value: bigint) => `${value / BigInt(1000)}.${String(value % BigInt(1000)).padStart(3, "0")}`;

export function formatInvoiceNumber(sequence: number, year: number, month: number) {
  const months = ["I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X", "XI", "XII"];
  if (
    !Number.isSafeInteger(sequence) ||
    sequence < 1 ||
    !Number.isSafeInteger(year) ||
    year < 2000 ||
    !months[month - 1]
  ) {
    throw new Error("Urutan atau tanggal nomor invoice tidak valid.");
  }
  return `INV/AMB/${String(sequence).padStart(3, "0")}/${months[month - 1]}/${year}`;
}

/** A DP requested as a percentage of, or an amount out of, the order value after discount and before tax. */
export type DpRequest = { mode: "percent" | "amount"; value: string };

/**
 * DP invoice: the DP is a share of the order after discount (before tax). Its tax basis
 * (DPP Nilai Lain) and PPN are the same share of the quotation's, so each line keeps its
 * own tax method. Grand total = DP + PPN; that grand total is what is billed and later
 * credited against the delivery and settlement invoices.
 */
export function calculateDpInvoice(lines: InvoiceSourceLine[], request: DpRequest) {
  const quote = calculateQuote(lines);
  const base = money(quote.subtotal);
  if (base <= BigInt(0)) throw new Error("Nilai order setelah diskon harus lebih dari nol.");
  let percentBasisPoints: bigint | null = null;
  let net: bigint;
  if (request.mode === "percent") {
    if (!/^\d{1,3}(?:\.\d{1,2})?$/.test(request.value)) throw new Error("Persentase DP tidak valid.");
    percentBasisPoints = money(request.value);
    if (percentBasisPoints <= BigInt(0) || percentBasisPoints > BigInt(10000))
      throw new Error("Persentase DP harus lebih dari 0% dan paling banyak 100%.");
    net = roundDivide(base * percentBasisPoints, BigInt(10000));
  } else {
    net = money(request.value);
  }
  if (net <= BigInt(0) || net > base)
    throw new Error("DP harus lebih dari nol dan tidak boleh melebihi nilai order setelah diskon.");
  const gross = roundDivide(money(quote.gross) * net, base);
  const tax = roundDivide(money(quote.tax) * net, base);
  const dpp = roundDivide(money(quote.dpp) * net, base);
  return {
    kind: "dp" as const,
    dpMode: request.mode,
    dpPercent: percentBasisPoints === null ? null : centsText(percentBasisPoints),
    referenceLines: quote.lines.map((line, index) => ({
      ...line,
      lineId: lines[index].id,
      materialName: lines[index].materialName ?? "",
    })),
    referenceGross: quote.gross,
    referenceDiscount: quote.discount,
    referenceTotal: quote.total,
    gross: centsText(gross),
    discount: centsText(gross - net),
    goodsSubtotal: centsText(net),
    goodsTax: centsText(tax),
    goodsTotal: centsText(net + tax),
    subtotal: centsText(net),
    dpp: centsText(dpp),
    tax: centsText(tax),
    dpApplied: "0.00",
    amountDue: centsText(net + tax),
  };
}

function atQuantity(line: InvoiceSourceLine, billedQuantity: bigint) {
  if (!billedQuantity)
    return {
      gross: BigInt(0),
      discount: BigInt(0),
      subtotal: BigInt(0),
      dpp: BigInt(0),
      tax: BigInt(0),
      total: BigInt(0),
    };
  const ordered = quantity(line.quantity);
  const fullDiscount = money(calculateQuote([line]).discount);
  const proratedDiscount = roundDivide(fullDiscount * billedQuantity, ordered);
  const calculated = calculateQuote([
    {
      ...line,
      quantity: quantityText(billedQuantity),
      discountKind: "amount",
      discountValue: centsText(proratedDiscount),
    },
  ]);
  return {
    gross: money(calculated.gross),
    discount: money(calculated.discount),
    subtotal: money(calculated.subtotal),
    dpp: money(calculated.dpp),
    tax: money(calculated.tax),
    total: money(calculated.total),
  };
}

export function calculateDeliveryInvoice(input: {
  lines: InvoiceSourceLine[];
  shipment: InvoiceQuantity[];
  previouslyBilled: InvoiceQuantity[];
  dpApplied: string;
  priorDpApplied: string;
  dpIssued: string;
  dpTax: string;
  dpDpp: string;
  verifiedPayments: string;
}) {
  const selected = new Map(input.shipment.map((item) => [item.lineId, quantity(item.quantity)]));
  if (selected.size !== input.shipment.length || !selected.size)
    throw new Error("Pengiriman tidak memiliki rincian barang yang valid.");
  const previous = new Map<string, bigint>();
  for (const item of input.previouslyBilled)
    previous.set(item.lineId, (previous.get(item.lineId) ?? BigInt(0)) + quantity(item.quantity));
  const rows = input.lines.flatMap((line) => {
    const shipped = selected.get(line.id) ?? BigInt(0);
    if (!shipped) return [];
    const before = previous.get(line.id) ?? BigInt(0);
    const after = before + shipped;
    if (after > quantity(line.quantity)) throw new Error("Jumlah barang yang ditagih melebihi order.");
    const oldValue = atQuantity(line, before);
    const newValue = atQuantity(line, after);
    const difference = (key: keyof typeof oldValue) => centsText(newValue[key] - oldValue[key]);
    return [
      {
        lineId: line.id,
        description: line.description,
        materialName: line.materialName ?? "",
        quantity: quantityText(shipped),
        unit: line.unit,
        unitPrice: line.unitPrice,
        taxMethod: line.taxMethod ?? "legacy",
        discountKind: line.discountKind ?? "none",
        discountValue: line.discountValue ?? "0",
        gross: difference("gross"),
        discount: difference("discount"),
        subtotal: difference("subtotal"),
        dpp: difference("dpp"),
        tax: difference("tax"),
        total: difference("total"),
      },
    ];
  });
  if (!rows.length || rows.length !== selected.size) throw new Error("Barang pengiriman tidak cocok dengan order.");
  const sum = (key: "gross" | "discount" | "subtotal" | "dpp" | "tax" | "total") =>
    rows.reduce((value, row) => value + money(row[key]), BigInt(0));
  const applied = money(input.dpApplied);
  const previouslyApplied = money(input.priorDpApplied);
  const dpIssued = money(input.dpIssued);
  if (
    applied < BigInt(0) ||
    previouslyApplied + applied > dpIssued ||
    previouslyApplied + applied > money(input.verifiedPayments)
  ) {
    throw new Error("DP yang diterapkan melebihi DP terbit atau pembayaran terverifikasi.");
  }
  if (applied > sum("total")) throw new Error("DP yang diterapkan melebihi nilai barang pada invoice ini.");
  const share = (part: string) =>
    dpIssued
      ? roundDivide(money(part) * (previouslyApplied + applied), dpIssued) -
        roundDivide(money(part) * previouslyApplied, dpIssued)
      : BigInt(0);
  const creditTax = share(input.dpTax);
  const creditDpp = share(input.dpDpp);
  if (creditTax > sum("tax") || creditDpp > sum("dpp"))
    throw new Error("Pembagian DP tidak cocok dengan pajak barang pada pengiriman ini.");
  return {
    kind: "final" as const,
    lines: rows,
    gross: centsText(sum("gross")),
    discount: centsText(sum("discount")),
    goodsSubtotal: centsText(sum("subtotal")),
    goodsTax: centsText(sum("tax")),
    goodsTotal: centsText(sum("total")),
    subtotal: centsText(sum("subtotal") - (applied - creditTax)),
    dpp: centsText(sum("dpp") - creditDpp),
    tax: centsText(sum("tax") - creditTax),
    dpApplied: centsText(applied),
    amountDue: centsText(sum("total") - applied),
  };
}

/**
 * Settlement (pelunasan): bills every quantity not invoiced yet, without needing a shipment,
 * and automatically deducts the DP that is issued, not yet applied, and covered by verified payments.
 */
export function calculateSettlementInvoice(input: {
  lines: InvoiceSourceLine[];
  previouslyBilled: InvoiceQuantity[];
  priorDpApplied: string;
  dpIssued: string;
  dpTax: string;
  dpDpp: string;
  verifiedPayments: string;
}) {
  const billed = new Map<string, bigint>();
  for (const item of input.previouslyBilled)
    billed.set(item.lineId, (billed.get(item.lineId) ?? BigInt(0)) + quantity(item.quantity));
  const remaining = input.lines.flatMap((line) => {
    const left = quantity(line.quantity) - (billed.get(line.id) ?? BigInt(0));
    return left > BigInt(0) ? [{ lineId: line.id, quantity: quantityText(left) }] : [];
  });
  if (!remaining.length) throw new Error("Semua barang dalam order sudah ditagih.");
  const base = { ...input, shipment: remaining };
  const withoutDp = calculateDeliveryInvoice({ ...base, dpApplied: "0" });
  const available = [money(input.dpIssued), money(input.verifiedPayments)].reduce((low, value) =>
    value < low ? value : low,
  );
  const unapplied = available - money(input.priorDpApplied);
  const goodsTotal = money(withoutDp.goodsTotal);
  const applied = unapplied <= BigInt(0) ? BigInt(0) : unapplied > goodsTotal ? goodsTotal : unapplied;
  const result = applied ? calculateDeliveryInvoice({ ...base, dpApplied: centsText(applied) }) : withoutDp;
  return {
    ...result,
    kind: "settlement" as const,
    dpUnapplied: centsText(money(input.dpIssued) - money(input.priorDpApplied) - applied),
  };
}
