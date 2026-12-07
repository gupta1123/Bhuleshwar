type PartyFields = {
  buyerName?: string | null;
  buyerGstin?: string | null;
  vendorName?: string | null;
  supplierGstin?: string | null;
  invoiceNumber?: string | null;
  referenceInvoiceNumber?: string | null;
};

export type NamingDocument = { type: string; fields: PartyFields };
export type DirectoryParty = PartyFields & { type: string };

export const SUPPLIER_PENDING = "Supplier pending";
const companyGstin = "27AAACB2203M1ZZ";

function key(value?: string | null) {
  return (value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

function partyKey(value?: string | null) {
  return key((value || "").replace(/^m\s*\/\s*s\.?\s+/i, ""));
}

export function isBhuleshwarName(value?: string | null) {
  return /bhuleshwar|bhuleshvar|^bsapl(?:$|fy|20|trishul)/.test(key(value));
}

function isCompany(name?: string | null, gstin?: string | null) {
  const id = (gstin || "").trim().toUpperCase();
  return id === companyGstin || isBhuleshwarName(name);
}

function hasForeignBuyerGstin(gstin?: string | null) {
  const id = (gstin || "").trim().toUpperCase().replace(/\s+/g, "");
  return id.length === 15 && id !== companyGstin;
}

function sellerName(fields: PartyFields) {
  const name = (fields.vendorName || "").replace(/^m\s*\/\s*s\.?\s+/i, "").trim();
  return !key(name) || /^(na|unknown|none|nil|notavailable|notvisible|notapplicable)$/.test(key(name))
    || isCompany(name, fields.supplierGstin) ? "" : name;
}

export function purchaseCaseIdentity(documents: readonly NamingDocument[]) {
  const invoices = documents.filter(doc => doc.type === "Invoice" || doc.type === "Tax Invoice");
  if (!invoices.length) return null;

  const directEWayBills = documents.filter(
    doc => doc.type === "E-Way Bill" && isCompany(doc.fields.buyerName, doc.fields.buyerGstin)
  );
  const directEWayRefKeys = new Set(
    directEWayBills.map(({ fields }) => key(fields.referenceInvoiceNumber || fields.invoiceNumber)).filter(Boolean)
  );

  // Direct invoices: billed to BSAPL, or matched by a BSAPL-billed E-Way Bill on the same invoice number.
  const directInvoices = invoices.filter(({ fields }) =>
    isCompany(fields.buyerName, fields.buyerGstin) ||
    (Boolean(key(fields.invoiceNumber)) && directEWayRefKeys.has(key(fields.invoiceNumber)) && !hasForeignBuyerGstin(fields.buyerGstin))
  );
  const directRefKeys = new Set(
    directInvoices.map(({ fields }) => key(fields.invoiceNumber)).filter(Boolean)
  );

  const knownSellerKeys = new Set(
    [...invoices, ...directEWayBills].map(({ fields }) => key(sellerName(fields))).filter(Boolean)
  );

  // Same-invoice copies whose buyer name was OCR-truncated/misread still corroborate the confirmed BSAPL bill,
  // unless they carry a foreign buyer GSTIN or are billed to another seller in the trading chain.
  const matchingCopies = invoices.filter(({ fields }) => {
    const refKey = key(fields.invoiceNumber);
    if (!refKey || !directRefKeys.has(refKey)) return false;
    if (isCompany(fields.buyerName, fields.buyerGstin)) return true;
    if (hasForeignBuyerGstin(fields.buyerGstin)) return false;
    const buyerKey = partyKey(fields.buyerName);
    return !(buyerKey && knownSellerKeys.has(buyerKey));
  });

  const matchingEWayBills = directEWayBills.filter(({ fields }) => {
    const refKey = key(fields.referenceInvoiceNumber || fields.invoiceNumber);
    return Boolean(refKey && directRefKeys.has(refKey) && sellerName(fields));
  });

  const candidates = [...directInvoices, ...matchingCopies.filter(doc => !directInvoices.includes(doc))];
  const evidence = [...candidates, ...matchingEWayBills];
  const namedCopies = evidence.filter(({ fields }) => sellerName(fields));
  const namedRefKeys = new Set(
    namedCopies.map(({ fields }) => key(fields.invoiceNumber || fields.referenceInvoiceNumber)).filter(Boolean)
  );

  // A blank seller on a copy of the same direct invoice is missing evidence.
  // Keep an unidentified bill with a different or absent reference unresolved.
  const sellers = new Set(
    evidence
      .filter(({ fields }) => sellerName(fields) || !namedRefKeys.has(key(fields.invoiceNumber)))
      .map(({ fields }) => key(sellerName(fields)))
  );

  const refMap = new Map<string, string>();
  for (const { fields } of candidates) {
    const raw = fields.invoiceNumber?.trim();
    const refKey = key(raw);
    if (raw && refKey && !refMap.has(refKey)) refMap.set(refKey, raw);
  }

  const supplier = sellers.size === 1 && !sellers.has("") ? sellerName(namedCopies[0].fields) : SUPPLIER_PENDING;
  const invoiceNumber = refMap.size === 1 && sellers.size <= 1 ? [...refMap.values()][0] || "" : "";
  return { supplier, invoiceNumber, title: invoiceNumber ? supplier + " / " + invoiceNumber : supplier };
}
