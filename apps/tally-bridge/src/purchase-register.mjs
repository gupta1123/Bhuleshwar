// Read-only purchase register for GST reconciliation: one month of Purchase and
// Debit Note vouchers from a Tally company, in the books payload shape the
// reconciliation engine reads (see packages/shared gst-normalize fromBooks).

const SPECIAL_GROUPS = { "purchase accounts": "taxable", "duties & taxes": "tax" };
const TAX_HEADS = [
  [/igst/i, "igst"],
  [/cgst/i, "cgst"],
  [/sgst|utgst/i, "sgst"],
  [/cess/i, "cess"],
];

const round2 = (value) => Math.round((value + Number.EPSILON) * 100) / 100;

function decode(value) {
  return String(value ?? "")
    .replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&").replace(/&#(\d+);/g, (_, code) => (Number(code) >= 32 ? String.fromCodePoint(Number(code)) : " "))
    .replace(/\s+/g, " ").trim();
}

function escapeXml(value) {
  return String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

function blocks(xml, tag) {
  return [...String(xml).matchAll(new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?</${tag}>`, "g"))].map((match) => match[0]);
}

function field(block, tag) {
  const match = new RegExp(`<${tag}\\b[^>]*>([^<]*)</${tag}>`).exec(block);
  return match ? decode(match[1]) : "";
}

function attribute(block, name) {
  const match = new RegExp(`^<[A-Z]+\\b[^>]*\\b${name}="([^"]*)"`).exec(block);
  return match ? decode(match[1]) : "";
}

const isoFromTally = (value) => (/^\d{8}$/.test(value) ? `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6)}` : "");

export function monthRange(period) {
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(String(period));
  if (!match) throw new Error("Purchase register period must be YYYY-MM.");
  const last = new Date(Date.UTC(Number(match[1]), Number(match[2]), 0)).getUTCDate();
  return { from: `${match[1]}${match[2]}01`, to: `${match[1]}${match[2]}${String(last).padStart(2, "0")}` };
}

function collectionXml(company, type, fetch) {
  return `<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE><ID>GstRecoColl</ID></HEADER>
<BODY><DESC><STATICVARIABLES><SVCURRENTCOMPANY>${escapeXml(company)}</SVCURRENTCOMPANY><SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT></STATICVARIABLES>
<TDL><TDLMESSAGE><COLLECTION NAME="GstRecoColl" ISMODIFY="No"><TYPE>${type}</TYPE><FETCH>${fetch}</FETCH></COLLECTION></TDLMESSAGE></TDL></DESC></BODY></ENVELOPE>`;
}

export const buildLedgerMasterXml = (company) => collectionXml(company, "Ledger", "NAME,PARENT,PARTYGSTIN");
export const buildGroupMasterXml = (company) => collectionXml(company, "Group", "NAME,PARENT");
export const buildVoucherTypeXml = (company) => collectionXml(company, "VoucherType", "NAME,PARENT");

export function buildDayBookXml(company, from, to) {
  return `<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Data</TYPE><ID>Day Book</ID></HEADER><BODY><DESC><STATICVARIABLES><SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT><SVCURRENTCOMPANY>${escapeXml(company)}</SVCURRENTCOMPANY><SVFROMDATE TYPE="Date">${from}</SVFROMDATE><SVTODATE TYPE="Date">${to}</SVTODATE></STATICVARIABLES></DESC></BODY></ENVELOPE>`;
}

const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
// 20260901 -> 01-Sep-2026, the date literal Tally's formulae understand in any regional setting.
const tdlDate = (value) => `${value.slice(6, 8)}-${MONTH_NAMES[Number(value.slice(4, 6)) - 1]}-${value.slice(0, 4)}`;

const VOUCHER_FETCH =
  "DATE,VOUCHERTYPENAME,VOUCHERNUMBER,REFERENCE,REFERENCEDATE,PARTYLEDGERNAME,PARTYGSTIN,NARRATION,ISCANCELLED,ISOPTIONAL," +
  "LEDGERENTRIES.LEDGERNAME,LEDGERENTRIES.AMOUNT,ALLLEDGERENTRIES.LEDGERNAME,ALLLEDGERENTRIES.AMOUNT," +
  "ALLINVENTORYENTRIES.ACCOUNTINGALLOCATIONS.LEDGERNAME,ALLINVENTORYENTRIES.ACCOUNTINGALLOCATIONS.AMOUNT";

// A voucher collection answers for any company period; the Day Book report returns
// nothing when the date range is outside the period Tally has open for that company.
// With a from/to the month is filtered inside Tally. Without it a company with years of
// vouchers sends every one of them, which is far too slow (it timed out at 60 s).
export function buildVoucherCollectionXml(company, from, to) {
  if (!from || !to) return collectionXml(company, "Voucher", VOUCHER_FETCH);
  return `<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE><ID>GstRecoColl</ID></HEADER>
<BODY><DESC><STATICVARIABLES><SVCURRENTCOMPANY>${escapeXml(company)}</SVCURRENTCOMPANY><SVFROMDATE TYPE="Date">${from}</SVFROMDATE><SVTODATE TYPE="Date">${to}</SVTODATE><SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT></STATICVARIABLES>
<TDL><TDLMESSAGE><COLLECTION NAME="GstRecoColl" ISMODIFY="No"><TYPE>Voucher</TYPE><FETCH>${VOUCHER_FETCH}</FETCH><FILTERS>GstRecoMonth</FILTERS></COLLECTION>
<SYSTEM TYPE="Formulae" NAME="GstRecoMonth">$Date &gt;= $$Date:"${tdlDate(from)}" AND $Date &lt;= $$Date:"${tdlDate(to)}"</SYSTEM></TDLMESSAGE></TDL></DESC></BODY></ENVELOPE>`;
}

function parseNamedParents(xml, tag, extra) {
  const map = new Map();
  for (const block of blocks(xml, tag)) {
    const name = attribute(block, "NAME") || field(block, "NAME");
    if (name) map.set(name.toLowerCase(), { name, parent: field(block, "PARENT"), ...(extra ? extra(block) : {}) });
  }
  return map;
}

export const parseLedgerMasters = (xml) => parseNamedParents(xml, "LEDGER", (block) => ({ gstin: field(block, "PARTYGSTIN").toUpperCase() }));
export const parseGroups = (xml) => parseNamedParents(xml, "GROUP");
export const parseVoucherTypes = (xml) => parseNamedParents(xml, "VOUCHERTYPE");

// Walk up a parent chain until a name in `targets` is reached.
function ancestor(map, start, targets) {
  let name = String(start || "").toLowerCase();
  for (let depth = 0; name && depth < 12; depth += 1) {
    if (targets.has(name)) return name;
    name = String(map.get(name)?.parent || "").toLowerCase();
  }
  return "";
}

export function ledgerKind(ledgerName, ledgers, groups) {
  const ledger = ledgers.get(String(ledgerName).toLowerCase());
  if (!ledger) return "";
  const group = ancestor(groups, ledger.parent, new Set(Object.keys(SPECIAL_GROUPS)));
  const kind = SPECIAL_GROUPS[group];
  if (kind === "taxable") return "taxable";
  if (kind !== "tax" || /\b(tds|tcs)\b/i.test(ledger.name)) return "";
  return TAX_HEADS.find(([pattern]) => pattern.test(ledger.name))?.[1] ?? "";
}

function voucherEntries(voucher) {
  const ledgerBlocks = blocks(voucher, "ALLLEDGERENTRIES\\.LIST");
  const entries = ledgerBlocks.length ? ledgerBlocks : blocks(voucher, "LEDGERENTRIES\\.LIST");
  // ALLLEDGERENTRIES already includes the purchase allocations on some Tally
  // exports. Use the ledger total once per ledger, retaining inventory-only
  // ledgers and all split rows within the selected representation.
  const key = entry => field(entry, "LEDGERNAME").toLowerCase();
  const represented = new Set(entries.filter(e => Number(field(e, "AMOUNT"))).map(key));
  const allocations = blocks(voucher, "ACCOUNTINGALLOCATIONS\\.LIST");
  return [...entries, ...allocations.filter(e => !represented.has(key(e)))];
}

const expenseGroups = new Set(["direct expenses", "indirect expenses", "expenses (direct)", "expenses (indirect)", "fixed assets"]);

// Use the invoice's own input ledger rates. Never infer a rate from a portal
// match or use a balancing figure. Tally may round each tax head to rupees.
function supportedBase(tax, rates, extra) {
  const heads = ["cgst", "sgst", "igst"].filter(k => tax[k]);
  if (!extra || !heads.length || tax.cess || rates.size !== heads.length ||
      (tax.igst ? heads.length !== 1 : !tax.cgst || !tax.sgst || rates.get("cgst") !== rates.get("sgst"))) return false;
  const fits = base => heads.every(k => Math.abs(round2(base * rates.get(k) / 100) - tax[k]) <= 0.50);
  return !fits(tax.taxable) && fits(round2(tax.taxable + extra));
}

export function parsePurchaseRegister(dayBookXml, { ledgers, groups, voucherTypes, period }) {
  const vouchers = [];
  const skipped = { noGstin: [], cancelled: 0, outputGst: [] };
  // Ledger names used by a counted voucher that the master maps do not know. A cached
  // master copy that predates a new ledger shows up here and is then re-read from Tally.
  const unknownLedgers = new Set();
  for (const block of blocks(dayBookXml, "VOUCHER")) {
    const typeName = field(block, "VOUCHERTYPENAME") || attribute(block, "VCHTYPE");
    const base = ancestor(voucherTypes, typeName, new Set(["purchase", "debit note"]));
    if (!base) continue;
    if (/^yes$/i.test(field(block, "ISCANCELLED")) || /^yes$/i.test(field(block, "ISOPTIONAL"))) {
      skipped.cancelled += 1;
      continue;
    }
    const date = isoFromTally(field(block, "DATE"));
    if (date.slice(0, 7) !== period) continue;

    const party = field(block, "PARTYLEDGERNAME");
    const gstin = (field(block, "PARTYGSTIN") || ledgers.get(party.toLowerCase())?.gstin || "").toUpperCase();
    const number = field(block, "VOUCHERNUMBER");
    if (!gstin) {
      skipped.noGstin.push({ voucherNumber: number, partyName: party });
      continue;
    }

    const tax = { taxable: 0, cgst: 0, sgst: 0, igst: 0, cess: 0 };
    const rates = new Map();
    const costs = [];
    let voucherNet = 0, partyLines = 0, partyAmount = 0, hasOffset = false;
    let extra = 0, output = false, ambiguous = false;
    for (const entry of voucherEntries(block)) {
      const ledgerName = field(entry, "LEDGERNAME");
      if (ledgerName && !ledgers.has(ledgerName.toLowerCase())) unknownLedgers.add(ledgerName);
      const kind = ledgerKind(ledgerName, ledgers, groups);
      const amount = Number(field(entry, "AMOUNT")) || 0;
      if (!amount) continue;
      voucherNet += amount;
      if (party && ledgerName.toLowerCase() === party.toLowerCase()) {
        partyLines++;
        partyAmount = amount;
        continue;
      }
      if (base === "purchase" ? amount > 0 : amount < 0) hasOffset = true;
      if (kind && kind !== "taxable" && /\boutput\b/i.test(ledgerName)) {
        output = true;
        continue;
      }
      if (kind) tax[kind] += Math.abs(amount);
      const purchaseSide = base === "purchase" ? amount < 0 : amount > 0;
      if (kind && kind !== "taxable") {
        const rate = Number(ledgerName.match(/(\d+(?:\.\d+)?)\s*%/)?.[1]);
        if (!purchaseSide || !rate || rate > 100 || rates.has(kind) || !/\binput\b/i.test(ledgerName)) ambiguous = true;
        rates.set(kind, rate);
      } else if (!kind && purchaseSide && ledgerName.toLowerCase() !== party.toLowerCase() &&
                 !/\b(tds|tcs|round\s*off|discount|advance|exempt|non[- ]?gst)\b/i.test(ledgerName)) {
        const ledger = ledgers.get(ledgerName.toLowerCase());
        if (ledger && (ancestor(groups, ledger.parent, expenseGroups) || /^freight\b/i.test(ledgerName))) {
          extra += Math.abs(amount);
          costs.push(round2(Math.abs(amount)));
        }
      }
    }
    for (const key of Object.keys(tax)) tax[key] = round2(tax[key]);
    const taxSum = round2(tax.cgst + tax.sgst + tax.igst);
    if (output && !taxSum && !tax.cess) {
      skipped.outputGst.push({ voucherNumber: number, partyName: party });
      continue;
    }
    // Keep the purchase-account amount and the expense evidence independent of GST returns.
    // Whole-rupee splits and mixed rates can defeat the strict rate test.
    const purchaseBase = tax.taxable;
    const candidate = round2(purchaseBase + extra);
    const balanced = partyLines===1 && partyAmount>0 && round2(voucherNet)===0;
    const singleRate = (tax.igst && !tax.cgst && !tax.sgst && rates.has("igst")) ||
      (!tax.igst && tax.cgst && tax.sgst && rates.has("cgst") && rates.get("cgst")===rates.get("sgst"));
    const fits = (value,limit) => [...rates].every(([head,rate]) =>
      Math.abs(Math.round(value*rate)-Math.round(tax[head]*100))<=limit);
    const eligible = base==="purchase" && balanced && !output && !ambiguous && !tax.cess &&
      singleRate && taxSum>0 && extra>0 && !fits(purchaseBase,50);
    let baseReview;
    if (!output && !ambiguous && supportedBase(tax, rates, extra)) tax.taxable = candidate;
    else if (eligible) {
      // A candidate is not proof of taxability. Preserve the independently
      // recorded debit lines for review even if their rate label is wrong.
      baseReview = {purchaseBase, costs, candidate,
        reason: fits(candidate,100) ? "rounding" : "split"};
    }
    // GST without a reliable purchase base does not establish invoice value.
    // Keep the party posting separate. Withholding can make it net of TDS.
    const unknownBase = !!baseReview || (tax.taxable === 0 && taxSum + tax.cess > 0);
    const partyValue = partyLines === 1 && (base === "purchase" ? partyAmount > 0 : partyAmount < 0)
      ? round2(Math.abs(partyAmount)) : null;
    const narration = field(block, "NARRATION");
    vouchers.push({
      voucherNumber: number,
      voucherType: base === "debit note" ? "Debit Note" : "Purchase",
      voucherDate: date,
      partyGSTIN: gstin,
      partyName: party,
      supplierInvoiceNo: field(block, "REFERENCE"),
      supplierInvoiceDate: isoFromTally(field(block, "REFERENCEDATE")) || date,
      docType: base === "debit note" ? "crn" : "inv",
      taxRate: tax.taxable ? Math.round((taxSum / tax.taxable) * 100) : 0,
      ...(baseReview ? {baseReview} : {}),
      taxableValue: tax.taxable, cgst: tax.cgst, sgst: tax.sgst, igst: tax.igst, cess: tax.cess,
      roundOff: 0,
      ...(partyValue !== null ? {partyAmount: partyValue} : {}),
      ...(unknownBase ? {taxableValueVerified: false} : {}),
      grandTotal: unknownBase || (!tax.taxable && !taxSum && !tax.cess && partyValue !== null)
        ? (!hasOffset && round2(voucherNet) === 0 ? partyValue : null)
        : round2(tax.taxable + taxSum + tax.cess),
      natureOfTransaction: base === "debit note" ? "Debit Note" : "Purchase",
      // Tally has no "claimed in 3B" flag; a booking alone cannot establish eligibility.
      itcClaimedIn3B: null,
      itcEligibility: "unknown",
      narration,
    });
  }
  return { vouchers, skipped, unknownLedgers };
}

// Ledger and group masters barely change between months, yet reading them cold from a
// large company took ~47 s. They come from, in order: the Local Agent's incremental
// catalogue, a short in-memory copy from an earlier month in this run, then Tally.
const MASTER_CACHE_MS = 15 * 60_000;
const masterCache = new Map();

export function clearRegisterMasterCache() {
  masterCache.clear();
}

function localMasterMaps(localMasters) {
  const ledgerRows = Array.isArray(localMasters?.ledgers) ? localMasters.ledgers : [];
  const groupRows = Array.isArray(localMasters?.groups) ? localMasters.groups : [];
  if (!ledgerRows.length || !groupRows.length) return null;
  const toMap = (rows, extra) => {
    const map = new Map();
    for (const row of rows) {
      const name = decode(row?.name);
      if (name) map.set(name.toLowerCase(), { name, parent: decode(row.parent), ...(extra ? extra(row) : {}) });
    }
    return map;
  };
  return {
    ledgers: toMap(ledgerRows, (row) => ({ gstin: String(row.gstin ?? "").trim().toUpperCase() })),
    groups: toMap(groupRows),
  };
}

// `exportXml(xml, label)` posts one request to Tally and returns the response text.
// `localMasters` is the Local Agent's cached `{ ledgers, groups }` when it has one.
export async function fetchPurchaseRegister({ exportXml, company, period, localMasters = null, now = Date.now }) {
  if (!company) throw new Error("Purchase register read requires a Tally company.");
  const { from, to } = monthRange(period);
  const cacheKey = company.trim().toLowerCase();

  // Tally answers one request at a time, so these run in sequence.
  const readMastersFromTally = async () => {
    const ledgers = parseLedgerMasters(await exportXml(buildLedgerMasterXml(company), "GST register ledgers"));
    const groups = parseGroups(await exportXml(buildGroupMasterXml(company), "GST register groups"));
    masterCache.set(cacheKey, { at: now(), ledgers, groups });
    return { ledgers, groups, source: "tally" };
  };
  const cached = masterCache.get(cacheKey);
  let masters = localMasterMaps(localMasters)
    ? { ...localMasterMaps(localMasters), source: "local_catalogue" }
    : cached && now() - cached.at < MASTER_CACHE_MS
      ? { ledgers: cached.ledgers, groups: cached.groups, source: "memory_cache" }
      : await readMastersFromTally();

  const voucherTypes = parseVoucherTypes(await exportXml(buildVoucherTypeXml(company), "GST register voucher types"));
  let dayBook = await exportXml(buildVoucherCollectionXml(company, from, to), "GST register vouchers");
  if (!blocks(dayBook, "VOUCHER").length) dayBook = await exportXml(buildDayBookXml(company, from, to), "GST register day book");

  let parsed = parsePurchaseRegister(dayBook, { ledgers: masters.ledgers, groups: masters.groups, voucherTypes, period });
  // A saved copy that predates a new ledger would misread that voucher's tax. If any
  // voucher uses a ledger the saved copy lacks, re-read the masters from Tally and re-parse
  // the voucher text already in hand; no second voucher read is needed.
  if (masters.source !== "tally" && parsed.unknownLedgers.size) {
    masters = await readMastersFromTally();
    parsed = parsePurchaseRegister(dayBook, { ledgers: masters.ledgers, groups: masters.groups, voucherTypes, period });
  }
  return {
    companyName: company,
    period,
    system: "Tally (live)", registerVersion: 2,
    generatedAt: new Date().toISOString(),
    mastersSource: masters.source,
    vouchers: parsed.vouchers,
    skipped: parsed.skipped,
  };
}
