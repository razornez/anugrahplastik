"use client";

import { SubmitButton } from "@/components/submit-button";
import { useActionState, useCallback, useEffect, useId, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { useAdminToast } from "@/components/admin-ui";
import { saveShipmentInline, type ShipmentActionState } from "@/features/operations/workflow-actions";
import { formatCustomerAddress, type TransactionCustomerSnapshot } from "@/features/operations/customer-profile";
import { useTransactionDraft } from "@/components/use-transaction-draft";
import {
  defaultPackagingColumns,
  emptyDeliveryDetails,
  emptyLogistics,
  packagingColumnsFor,
  packagingValue,
  type DeliveryDetails,
  type PackagingColumn,
  type ShipmentLogistics,
} from "@/features/operations/delivery-note";

type Line = { id: string; description: string; material: string; unit: string; remaining: number };
type InitialItem = { lineId: string; quantity: string; logistics: ShipmentLogistics };
type AddressMode = "quotation" | "custom";
const initialAction: ShipmentActionState = { ok: false, message: "", fieldErrors: {} };
const maxPackagingColumns = 6;

function jakartaInputDay(value?: Date | null) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(value ?? new Date());
}

/** Values of the editable packaging columns, seeded from older fixed fields when editing a legacy shipment. */
function packagingValues(items: InitialItem[], columns: PackagingColumn[]) {
  return Object.fromEntries(
    items.map((item) => [
      item.lineId,
      Object.fromEntries(columns.map((column) => [column.key, packagingValue(item.logistics, column.key)])),
    ]),
  );
}

export function TransactionShipmentForm({
  transactionId,
  lines,
  customerName,
  customerAddress,
  customerSnapshot,
  quotationRecipient,
  shipmentId,
  initialShipDate,
  initialDeliveryNo = "",
  suggestedDeliveryNo = "",
  defaultSenderName = "",
  initialItems = [],
  initialDetails: savedDetails = emptyDeliveryDetails,
}: {
  transactionId: string;
  lines: Line[];
  customerName: string;
  customerAddress: string;
  customerSnapshot?: TransactionCustomerSnapshot | null;
  /** Recipient saved on the quotation; null when the quotation letter is not saved yet. */
  quotationRecipient?: { name: string; address: string } | null;
  shipmentId?: string;
  initialShipDate?: Date | null;
  initialDeliveryNo?: string;
  /** The next number in the sequence; a new shipment starts with it filled in and still editable. */
  suggestedDeliveryNo?: string;
  /** The company name a new shipment starts with as "Nama pengirim". */
  defaultSenderName?: string;
  initialItems?: InitialItem[];
  initialDetails?: DeliveryDetails;
}) {
  const router = useRouter();
  const notify = useAdminToast();
  const id = useId();
  // New shipments start with the next delivery number and the company as sender; both can be changed.
  const initialDeliveryNumber = initialDeliveryNo || (shipmentId ? "" : suggestedDeliveryNo);
  const initialDetails = useMemo(
    () => (shipmentId || savedDetails.senderName ? savedDetails : { ...savedDetails, senderName: defaultSenderName }),
    [defaultSenderName, savedDetails, shipmentId],
  );
  const [result, formAction, pending] = useActionState(saveShipmentInline, initialAction);
  const [operationKey] = useState(() => crypto.randomUUID());
  const primaryContact =
    customerSnapshot?.contacts.find((contact) => contact.isPrimary) ?? customerSnapshot?.contacts[0];
  const primaryAddress =
    customerSnapshot?.deliveryAddresses.find((item) => item.id === customerSnapshot.selectedDeliveryAddressId) ??
    customerSnapshot?.deliveryAddresses.find((item) => item.isDefault);
  const initialRecipient = shipmentId ? customerName : primaryContact?.name || customerName;
  const initialAddress = shipmentId ? customerAddress : formatCustomerAddress(primaryAddress) || customerAddress;
  const initialContactId = initialDetails.recipientContactId || (!shipmentId ? (primaryContact?.id ?? "") : "");
  const initialAddressId = initialDetails.deliveryAddressId || (!shipmentId ? (primaryAddress?.id ?? "") : "");
  // New shipments follow the quotation when it has an address; saved ones keep the mode they were saved with.
  const initialMode: AddressMode = shipmentId
    ? initialDetails.addressMode === "quotation" && quotationRecipient
      ? "quotation"
      : "custom"
    : quotationRecipient
      ? "quotation"
      : "custom";
  const initialColumns = useMemo(() => packagingColumnsFor(initialDetails), [initialDetails]);
  const defaultShipDay = useMemo(() => jakartaInputDay(initialShipDate), [initialShipDate]);
  const initialQuantities = useMemo(
    () =>
      Object.fromEntries(
        lines.map((line) => [
          line.id,
          initialItems.find((item) => item.lineId === line.id)?.quantity ??
            (line.remaining > 0 && !shipmentId ? String(line.remaining) : ""),
        ]),
      ),
    [initialItems, lines, shipmentId],
  );
  const initialRemarks = useMemo(
    () => Object.fromEntries(initialItems.map((item) => [item.lineId, item.logistics.remark])),
    [initialItems],
  );
  const initialPackaging = useMemo(() => packagingValues(initialItems, initialColumns), [initialColumns, initialItems]);

  const [addressMode, setAddressMode] = useState<AddressMode>(initialMode);
  const [recipient, setRecipient] = useState(initialRecipient);
  const [address, setAddress] = useState(initialAddress);
  const [contactId, setContactId] = useState(initialContactId);
  const [addressId, setAddressId] = useState(initialAddressId);
  const [details, setDetails] = useState(initialDetails);
  const [shipDay, setShipDay] = useState(defaultShipDay);
  const [deliveryNo, setDeliveryNo] = useState(initialDeliveryNumber);
  const [columns, setColumns] = useState<PackagingColumn[]>(initialColumns);
  const [quantities, setQuantities] = useState<Record<string, string>>(initialQuantities);
  const [remarks, setRemarks] = useState<Record<string, string>>(initialRemarks);
  const [packaging, setPackaging] = useState<Record<string, Record<string, string>>>(initialPackaging);

  const initialDraft = useMemo(
    () => ({
      addressMode: initialMode,
      quantities: initialQuantities,
      remarks: initialRemarks,
      packaging: initialPackaging,
      columns: initialColumns,
      recipient: initialRecipient,
      address: initialAddress,
      contactId: initialContactId,
      addressId: initialAddressId,
      details: initialDetails,
      shipDay: defaultShipDay,
      deliveryNo: initialDeliveryNumber,
    }),
    [
      defaultShipDay,
      initialAddress,
      initialAddressId,
      initialColumns,
      initialContactId,
      initialDeliveryNumber,
      initialDetails,
      initialMode,
      initialPackaging,
      initialQuantities,
      initialRecipient,
      initialRemarks,
    ],
  );
  const restore = useCallback(
    (draft: typeof initialDraft) => {
      setAddressMode(draft.addressMode);
      setQuantities(draft.quantities);
      setRemarks(draft.remarks);
      setPackaging(draft.packaging);
      setColumns(draft.columns);
      setRecipient(draft.recipient);
      setAddress(draft.address);
      setContactId(draft.contactId);
      setAddressId(draft.addressId);
      // A draft saved before these two had defaults holds empty values; a new shipment fills them in again.
      setDetails(
        shipmentId || draft.details.senderName
          ? draft.details
          : { ...draft.details, senderName: initialDetails.senderName },
      );
      setShipDay(draft.shipDay);
      setDeliveryNo(draft.deliveryNo || initialDeliveryNumber);
    },
    [initialDeliveryNumber, initialDetails.senderName, shipmentId],
  );
  const { restored, discard, clear } = useTransactionDraft({
    key: `${transactionId}:shipment:${shipmentId ?? "new"}`,
    value: {
      addressMode,
      quantities,
      remarks,
      packaging,
      columns,
      recipient,
      address,
      contactId,
      addressId,
      details,
      shipDay,
      deliveryNo,
    },
    initial: initialDraft,
    restore,
  });

  const selected = lines
    .filter((line) => Number(quantities[line.id] ?? 0) > 0)
    .map((line) => {
      // Karung/pack counts of older shipments now live in the packaging columns, so only the
      // weights are carried over; a stale pack × per-pack pair would block editing the quantity.
      const previous = initialItems.find((item) => item.lineId === line.id)?.logistics ?? emptyLogistics;
      return {
        lineId: line.id,
        quantity: quantities[line.id],
        logistics: {
          ...emptyLogistics,
          grossKg: previous.grossKg,
          netKg: previous.netKg,
          packaging: Object.fromEntries(
            columns
              .map((column) => [column.key, (packaging[line.id]?.[column.key] ?? "").trim()])
              .filter(([, value]) => value),
          ),
          remark: (remarks[line.id] ?? "").trim(),
        },
      };
    });
  const columnLabelsValid =
    columns.every((column) => column.label.trim()) &&
    new Set(columns.map((column) => column.label.trim().toLowerCase())).size === columns.length;

  useEffect(() => {
    if (!result.message) return;
    notify({
      title: result.ok ? "Pengiriman tersimpan" : "Periksa pengiriman",
      message: result.message,
      tone: result.ok ? "success" : "error",
    });
    if (result.ok) {
      clear();
      router.refresh();
    }
  }, [clear, notify, result, router]);

  const addColumn = () =>
    setColumns((current) =>
      current.length >= maxPackagingColumns
        ? current
        : [...current, { key: `col-${Date.now().toString(36)}`, label: "Kolom baru" }],
    );
  const renameColumn = (key: string, label: string) =>
    setColumns((current) => current.map((column) => (column.key === key ? { ...column, label } : column)));
  const removeColumn = (key: string) => setColumns((current) => current.filter((column) => column.key !== key));

  return (
    <form
      action={formAction}
      aria-busy={pending}
      className="transaction-shipment-form shipment-form"
      data-controlled-draft="true"
    >
      <input name="transactionId" type="hidden" value={transactionId} />
      <input name="operationKey" type="hidden" value={operationKey} />
      {shipmentId ? <input name="shipmentId" type="hidden" value={shipmentId} /> : null}
      <input name="items" type="hidden" value={JSON.stringify(selected)} />
      <input
        name="packagingColumns"
        type="hidden"
        value={JSON.stringify(columns.map((column) => ({ key: column.key, label: column.label.trim() })))}
      />
      <input name="addressMode" type="hidden" value={addressMode} />
      <input name="recipientContactId" type="hidden" value={addressMode === "custom" ? contactId : ""} />
      <input name="deliveryAddressId" type="hidden" value={addressMode === "custom" ? addressId : ""} />
      {restored ? (
        <div className="transaction-draft-restored" role="status">
          Draft belum disimpan dipulihkan.{" "}
          <button onClick={discard} type="button">
            Buang draft
          </button>
        </div>
      ) : null}
      {result.message ? (
        <p
          className={result.ok ? "transaction-inline-success" : "transaction-inline-error"}
          role={result.ok ? "status" : "alert"}
        >
          {result.message}
        </p>
      ) : null}

      <section className="shipment-form__section">
        <h4 className="shipment-form__heading">Surat jalan</h4>
        <div className="shipment-form__grid">
          <label>
            Nomor surat jalan
            <input
              maxLength={80}
              name="deliveryNo"
              onChange={(event) => setDeliveryNo(event.target.value)}
              placeholder={suggestedDeliveryNo ? `Otomatis: ${suggestedDeliveryNo}` : "Dibuat otomatis saat PDF terbit"}
              value={deliveryNo}
            />
            <small>
              {suggestedDeliveryNo && !shipmentId
                ? "Terisi otomatis dengan nomor berikutnya. Boleh diubah selama barang belum dikirim."
                : "Kosongkan untuk nomor otomatis. Nomor bisa diubah selama barang belum dikirim."}
            </small>
            {result.fieldErrors.deliveryNo ? (
              <small className="transaction-inline-error">{result.fieldErrors.deliveryNo}</small>
            ) : null}
          </label>
          <label>
            Tanggal kirim
            <input name="shipDate" onChange={(event) => setShipDay(event.target.value)} type="date" value={shipDay} />
            {result.fieldErrors.shipDate ? (
              <small className="transaction-inline-error">{result.fieldErrors.shipDate}</small>
            ) : null}
          </label>
        </div>
      </section>

      <section aria-labelledby={`${id}-address`} className="shipment-form__section" role="group">
        <h4 className="shipment-form__heading" id={`${id}-address`}>
          Alamat pengiriman
        </h4>
        <div className="shipment-form__choices">
          <label className="shipment-form__choice" data-disabled={!quotationRecipient || undefined}>
            <input
              checked={addressMode === "quotation"}
              disabled={!quotationRecipient}
              name={`${id}-address-mode`}
              onChange={() => setAddressMode("quotation")}
              type="radio"
            />{" "}
            Sesuai surat penawaran
          </label>
          <label className="shipment-form__choice">
            <input
              checked={addressMode === "custom"}
              name={`${id}-address-mode`}
              onChange={() => setAddressMode("custom")}
              type="radio"
            />{" "}
            Alamat berbeda (tulis manual)
          </label>
        </div>
        {!quotationRecipient ? <small>Alamat surat penawaran belum disimpan, jadi alamat ditulis manual.</small> : null}
        {addressMode === "quotation" && quotationRecipient ? (
          <div className="shipment-form__quoted" data-testid="quotation-address">
            <strong>{quotationRecipient.name}</strong>
            <span>{quotationRecipient.address}</span>
          </div>
        ) : null}
        {/* Hidden while following the quotation; the server reads the saved quotation instead. */}
        <input name="recipient" type="hidden" value={addressMode === "custom" ? recipient : ""} />
        <input name="address" type="hidden" value={addressMode === "custom" ? address : ""} />
        {addressMode === "custom" ? (
          <div className="shipment-form__grid">
            {customerSnapshot?.contacts?.length ? (
              <label>
                Pilih PIC dari data transaksi
                <select
                  value={contactId}
                  onChange={(event) => {
                    setContactId(event.target.value);
                    const contact = customerSnapshot.contacts.find((item) => item.id === event.target.value);
                    if (contact) setRecipient(contact.name);
                  }}
                >
                  <option value="">Isi sendiri</option>
                  {customerSnapshot.contacts.map((contact, index) => (
                    <option key={contact.id ?? index} value={contact.id ?? `snapshot-${index}`}>
                      {contact.name}
                      {contact.isPrimary ? " · PIC utama" : ""}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            <label>
              Nama penerima (PIC)
              <input maxLength={160} onChange={(event) => setRecipient(event.target.value)} value={recipient} />
              {result.fieldErrors.recipient ? (
                <small className="transaction-inline-error">{result.fieldErrors.recipient}</small>
              ) : null}
            </label>
            {customerSnapshot?.deliveryAddresses?.length ? (
              <label>
                Pilih alamat dari data transaksi
                <select
                  value={addressId}
                  onChange={(event) => {
                    setAddressId(event.target.value);
                    const option = customerSnapshot.deliveryAddresses.find((item) => item.id === event.target.value);
                    if (option) setAddress(formatCustomerAddress(option));
                  }}
                >
                  <option value="">Isi sendiri</option>
                  {customerSnapshot.deliveryAddresses.map((option, index) => (
                    <option key={option.id ?? index} value={option.id ?? `snapshot-${index}`}>
                      {option.label || `Alamat ${index + 1}`}
                      {option.isDefault ? " · default" : ""}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            <label className="shipment-form__wide">
              Alamat pengiriman
              <textarea
                maxLength={1000}
                onChange={(event) => setAddress(event.target.value)}
                rows={3}
                value={address}
              />
            </label>
          </div>
        ) : null}
        {result.fieldErrors.address ? (
          <small className="transaction-inline-error">{result.fieldErrors.address}</small>
        ) : null}
      </section>

      <section className="shipment-form__section">
        <h4 className="shipment-form__heading">Barang yang dikirim</h4>
        <div className="grid-sheet-scroll">
          <table className="grid-sheet grid-sheet--shipment" data-testid="shipment-table">
            <thead>
              <tr>
                <th aria-label="Nomor baris" className="grid-sheet__no" scope="col" />
                <th scope="col">Deskripsi</th>
                <th scope="col">Material</th>
                <th scope="col">Qty</th>
                <th scope="col">Satuan</th>
                {columns.map((column, index) => (
                  <th className="shipment-form__colhead" key={column.key} scope="col">
                    <span className="shipment-form__colname">
                      <input
                        aria-label={`Nama kolom kemasan ${index + 1}`}
                        maxLength={40}
                        onChange={(event) => renameColumn(column.key, event.target.value)}
                        value={column.label}
                      />
                      <button
                        aria-label={`Hapus kolom ${column.label || index + 1}`}
                        onClick={() => removeColumn(column.key)}
                        title="Hapus kolom"
                        type="button"
                      >
                        ×
                      </button>
                    </span>
                  </th>
                ))}
                <th scope="col">Keterangan</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((line, lineIndex) => (
                <tr key={line.id}>
                  <td className="grid-sheet__no">{lineIndex + 1}</td>
                  <td>{line.description}</td>
                  <td>{line.material || "-"}</td>
                  <td className="shipment-form__qty">
                    <input
                      aria-label={`Jumlah dikirim: ${line.description}`}
                      disabled={line.remaining <= 0}
                      inputMode="decimal"
                      max={line.remaining}
                      min="0"
                      onChange={(event) => setQuantities((current) => ({ ...current, [line.id]: event.target.value }))}
                      step="0.001"
                      type="number"
                      value={quantities[line.id] ?? ""}
                    />
                    <small>tersedia {line.remaining}</small>
                    {result.fieldErrors[`items:${line.id}`] ? (
                      <small className="transaction-inline-error" role="alert">
                        {result.fieldErrors[`items:${line.id}`]}
                      </small>
                    ) : null}
                  </td>
                  <td>{line.unit}</td>
                  {columns.map((column) => (
                    <td key={column.key}>
                      <input
                        aria-label={`${column.label || "Kemasan"}: ${line.description}`}
                        maxLength={40}
                        onChange={(event) =>
                          setPackaging((current) => ({
                            ...current,
                            [line.id]: { ...(current[line.id] ?? {}), [column.key]: event.target.value },
                          }))
                        }
                        value={packaging[line.id]?.[column.key] ?? ""}
                      />
                    </td>
                  ))}
                  <td>
                    <input
                      aria-label={`Keterangan: ${line.description}`}
                      maxLength={300}
                      onChange={(event) => setRemarks((current) => ({ ...current, [line.id]: event.target.value }))}
                      value={remarks[line.id] ?? ""}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="shipment-form__tools">
          <button disabled={columns.length >= maxPackagingColumns} onClick={addColumn} type="button">
            + Kolom kemasan
          </button>
          {columns.length !== defaultPackagingColumns.length ||
          columns.some((column, index) => column.label !== defaultPackagingColumns[index]?.label) ? (
            <button onClick={() => setColumns(defaultPackagingColumns)} type="button">
              Kembalikan kolom default
            </button>
          ) : null}
          <small>Kolom kemasan boleh dikosongkan, diganti nama, atau dihapus.</small>
        </div>
        {!columnLabelsValid ? (
          <p className="transaction-inline-error" role="alert">
            Nama kolom kemasan wajib diisi dan tidak boleh sama.
          </p>
        ) : null}
        {result.fieldErrors.items ? (
          <p className="transaction-inline-error" role="alert">
            {result.fieldErrors.items}
          </p>
        ) : null}
      </section>

      <section className="shipment-form__section">
        <h4 className="shipment-form__heading">Pengantaran</h4>
        <div className="shipment-form__grid">
          <label>
            Nama pengirim
            <input
              maxLength={120}
              name="senderName"
              onChange={(event) => setDetails((current) => ({ ...current, senderName: event.target.value }))}
              value={details.senderName}
            />
            {!shipmentId && defaultSenderName ? <small>Terisi nama perusahaan. Boleh diubah.</small> : null}
          </label>
          <label>
            <span>
              Nama supir <em className="shipment-form__optional">(opsional)</em>
            </span>
            <input
              maxLength={120}
              name="driverName"
              onChange={(event) => setDetails((current) => ({ ...current, driverName: event.target.value }))}
              value={details.driverName}
            />
          </label>
          <label>
            <span>
              Nomor polisi kendaraan <em className="shipment-form__optional">(opsional)</em>
            </span>
            <input
              maxLength={32}
              name="vehiclePlate"
              onChange={(event) => setDetails((current) => ({ ...current, vehiclePlate: event.target.value }))}
              value={details.vehiclePlate}
            />
          </label>
          <label>
            <span>
              Nama penerima untuk ruang tanda tangan <em className="shipment-form__optional">(opsional)</em>
            </span>
            <input
              maxLength={120}
              name="receiverSignatureName"
              onChange={(event) => setDetails((current) => ({ ...current, receiverSignatureName: event.target.value }))}
              value={details.receiverSignatureName}
            />
          </label>
          <label className="shipment-form__wide">
            <span>
              Catatan pengiriman <em className="shipment-form__optional">(opsional)</em>
            </span>
            <textarea
              maxLength={1500}
              name="note"
              onChange={(event) => setDetails((current) => ({ ...current, note: event.target.value }))}
              rows={2}
              value={details.note}
            />
          </label>
        </div>
      </section>

      <div className="shipment-form__footer">
        <small>
          {selected.length ? `${selected.length} barang akan dikirim.` : "Isi jumlah kirim untuk minimal satu barang."}
        </small>
        <SubmitButton disabled={!selected.length || !columnLabelsValid} pending={pending}>
          {pending ? "Menyimpan…" : shipmentId ? "Simpan koreksi pengiriman" : "Siapkan pengiriman"}
        </SubmitButton>
      </div>
    </form>
  );
}
