export type CustomerAddressKind = "billing" | "delivery";

export type CustomerAddressInput = {
  id?: string;
  kind: CustomerAddressKind;
  label: string;
  countryCode: string;
  countryName: string;
  addressLine: string;
  provinceCode: string;
  provinceName: string;
  regencyCode: string;
  regencyName: string;
  districtCode: string;
  districtName: string;
  villageCode: string;
  villageName: string;
  postalCode: string;
  isDefault: boolean;
  isStructured: boolean;
};

export type CustomerContactInput = {
  id?: string;
  name: string;
  position: string;
  email: string;
  phone: string;
  isPrimary: boolean;
};

export type CustomerProfileInput = {
  id?: string;
  code?: string;
  name: string;
  taxId: string;
  status: "active" | "inactive";
  contacts: CustomerContactInput[];
  billingAddress: CustomerAddressInput | null;
  deliveryAddresses: CustomerAddressInput[];
  legacyBillingAddress?: string;
  legacyDeliveryAddress?: string;
};

export type TransactionCustomerSnapshot = {
  version: 1;
  capturedAt: string;
  customerId: string;
  name: string;
  taxId: string;
  contacts: CustomerContactInput[];
  billingAddress: CustomerAddressInput | null;
  deliveryAddresses: CustomerAddressInput[];
  selectedDeliveryAddressId: string | null;
};

export type CustomerProfileActionState = {
  ok: boolean;
  message?: string;
  fieldErrors?: Record<string, string>;
  profile?: CustomerProfileInput;
};

const upper = (value: string | null | undefined) => (value ?? "").trim().replace(/\s+/g, " ").toUpperCase();
// Street text keeps the line breaks the user typed; only spacing inside each line is normalised.
const upperLines = (value: string | null | undefined) => (value ?? "").split(/\r?\n/).map(upper).filter(Boolean);

// Kemendagri village codes end in 1xxx for a kelurahan and 2xxx for a desa.
function villagePart(address: CustomerAddressInput) {
  const name = upper(address.villageName);
  if (!name || /^(DESA|KEL\.|KELURAHAN)\s/.test(name)) return name;
  const kind = address.villageCode?.split(".")[3]?.charAt(0);
  return kind === "1" ? `KEL. ${name}` : kind === "2" ? `DESA ${name}` : name;
}

function districtPart(address: CustomerAddressInput) {
  const name = upper(address.districtName);
  return !name || /^KEC(\.|AMATAN)\s/.test(name) ? name : `KEC. ${name}`;
}

function regencyPart(address: CustomerAddressInput) {
  const name = upper(address.regencyName);
  if (name.startsWith("KABUPATEN ")) return `KAB. ${name.slice("KABUPATEN ".length)}`;
  return name;
}

function provincePart(address: CustomerAddressInput) {
  const name = upper(address.provinceName);
  return !name || /^PROV(\.|INSI)\s/.test(name) ? name : `PROV. ${name}`;
}

/**
 * Address lines for documents: uppercase, ordered street → desa/kelurahan →
 * kecamatan → kabupaten/kota → provinsi, so a narrow PDF column wraps downward.
 */
export function formatCustomerAddressLines(address: CustomerAddressInput | null | undefined) {
  if (!address) return [];
  if (address.countryCode !== "ID")
    return [...upperLines(address.addressLine), upper(address.countryName)].filter(Boolean);
  const local = [villagePart(address), districtPart(address)].filter(Boolean).join(", ");
  const regional = [regencyPart(address), [provincePart(address), upper(address.postalCode)].filter(Boolean).join(" ")]
    .filter(Boolean)
    .join(", ");
  return [...upperLines(address.addressLine), local, regional].filter(Boolean);
}

export function formatCustomerAddress(address: CustomerAddressInput | null | undefined) {
  return formatCustomerAddressLines(address).join("\n");
}

export function customerProfileComplete(profile: CustomerProfileInput) {
  const primary = profile.contacts.find((contact) => contact.isPrimary);
  return Boolean(
    profile.name.trim() &&
    primary?.name.trim() &&
    formatCustomerAddress(profile.billingAddress).trim() &&
    (profile.billingAddress?.countryCode !== "ID" || profile.billingAddress.isStructured),
  );
}
