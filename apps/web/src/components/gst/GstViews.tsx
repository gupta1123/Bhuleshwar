"use client";

import { SupplierEvidence } from "./SupplierEvidence";
import { CalculationDetails } from "./CalculationDetails";
import { sourceFigures, documentTax, monthlyItems } from "./gst-figures";
import "./invoices.css";
import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUpDown, CalendarDays, ChevronDown, BookOpen, ArrowRight, Check, ChevronLeft, ChevronRight, ClipboardCheck, Copy, Info, Scale, Search, SlidersHorizontal, ChartNoAxesColumn } from "lucide-react";
import {
  ago, DECISION_LABEL, fmtDate, gstCall, inr, inrShort, periodLabel,
  type GstItem, type GstRun, type GstScopeInput, type GstSide,
} from "@/lib/gst-client";
import { exceedsTolerance, rateSource, supplierActions, needsReview, portalRates, issueTypes, invoiceValue, possibleReferences, reviewQueue, gstMagnitude, uncertainBase, relatedReports } from "./invoice-review";
import { Alert, btn, btnPrimary, card, Drawer, Empty, inputCls, Pill, TONE_TEXT, type Tone } from "./gst-ui";

// Some Tally ledgers use the GSTIN as the party name; that is not a name, so fall back to the portal's trade name.
const nameOf = (item: GstItem) => [item.books, item.g2b, item.g2a].map((s) => s?.supplierName?.trim() ?? "").find((n) => n && n.toUpperCase() !== item.gstin.toUpperCase()) ?? "";
const num = (value: unknown) => Number(value) || 0;
// One money format everywhere on the page: whole rupees, Indian grouping.
const rs = (value: unknown) => inr(Math.round(num(value)));

// What the person has to do, not what the matcher called it.
type Group = { id: string; label: string; hint: string; buckets: string[]; tone: Tone; dot: string };
const GROUPS: Group[] = [
  { id: "g:chase", label: "Missing in GSTR-2B", hint: "No corresponding 2B record in the selected period", buckets: ["booksOnly", "rule37A"], tone: "bad", dot: "#dd9a95" },
  { id: "g:books", label: "Check Tally bookings", hint: "Check unlinked entries, possible duplicates and credit restrictions", buckets: ["ineligible", "duplicate", "portalOnly", "reopened"], tone: "info", dot: "#8fc0e0" },
  { id: "g:amounts", label: "Document differences", hint: "Compare references, amounts, dates and adjustments", buckets: ["valueDiff"], tone: "warn", dot: "#e3b667" },
  { id: "g:timing", label: "Different reporting month", hint: "The supplier filed it in another month", buckets: ["periodShift"], tone: "stone", dot: "#b8ac9a" },
];
const groupOf = (bucket: string) => GROUPS.find((g) => g.buckets.includes(bucket));
export const isDecided = (item: GstItem) => ["accept", "reject"].includes(item.decision?.decision ?? "");
const taxOf = (side: GstSide) => (side ? side.tax.cgst + side.tax.sgst + side.tax.igst + side.tax.cess : undefined);
function taxableDiff(item: GstItem) {
  return item.bucket === "valueDiff" && !!item.books && !!item.g2b && !uncertainBase(item.books) &&
    exceedsTolerance(item,item.books.tax.taxable,item.g2b.tax.taxable);
}
function isDateOnly(item: GstItem) {
  const a = item.books, b = item.g2b;
  return item.bucket === "valueDiff" && !!a && !!b && !sameDate(a.invoiceDate, b.invoiceDate)
    && (["taxable", "cgst", "sgst", "igst", "cess", "total"] as const).every(k => Math.round(a.tax[k]*100) === Math.round(b.tax[k]*100));
}

// The engine keeps amount differences out of "at risk" (it reports them as a separate total), so the
// screens work it out per invoice: the part of the GST in Tally that the supplier did not file.
export const riskOf = (item: GstItem) => (item.bucket === "valueDiff" ? Math.max(0, (taxOf(item.books) ?? 0) - (taxOf(item.g2b) ?? 0)) : item.atRisk);

const dupVouchers = (item: GstItem) => (item.bucket === "duplicate" ? (/\(([^)]+)\)\s*$/.exec(item.reason)?.[1] ?? item.books?.voucherNumber ?? "").split(/,\s*/).filter(Boolean) : []);
const timesBooked = (item: GstItem) => (item.bucket === "duplicate" ? Math.max(2, dupVouchers(item).length) : 1);
const andList = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

// Test vouchers left in Tally (e.g. NYXTEST/26-27/001) should not look like real work.
const isTestEntry = (item: GstItem) => /NYXTEST|DUMMY|(^|[^A-Z])TEST([^A-Z]|$)/i.test(item.invoiceNo);
// Credit the supplier filed that is not in the Tally purchases for this month.
const unclaimedOf = (item: GstItem) => (item.bucket === "portalOnly" ? taxOf(item.g2b ?? item.g2a) ?? 0 : 0);

// One name per status, used by the filter rows, the badge and the side panel alike.
function statusOf(item: GstItem) {
  if (item.g2b?.skippedBooking || (item.books && item.gstin?.length===14)) return "Check GSTIN";
  if (item.books?.relatedNotes?.length) return "Check debit note";
  if (item.matchType==="fuzzy") return "Confirm reference";
  if (item.bucket==="periodShift" && issueTypes(item).includes("Amount mismatch")) return "Month and amount";
  if (item.bucket==="booksOnly" && taxOf(item.books)===0) return "No GST recorded";
  if (uncertainBase(item.books) && item.bucket==="valueDiff") return "Verify taxable base";
  if (taxableDiff(item)) return "Taxable value differs";
  if (item.bucket === "valueDiff") return isDateOnly(item) ? "Date differs" : "Amount differs";
  if (item.bucket === "portalOnly" && !item.g2b) return "GSTR-2A only";
  if (item.bucket === "portalOnly" && item.g2b?.rcm) return "Reverse charge";
  if (item.bucket === "portalOnly" && item.docType === "crn") return "Credit note";
  if (item.bucket === "portalOnly" && item.docType === "dbn") return "Supplier debit note";
  if (item.bucket === "booksOnly" && item.docType === "crn") return "Tally debit note";
  return ({
    matched: "Matched", booksOnly: "Tally only", rule37A: "Check 2B status", portalOnly: "No Tally link",
    duplicate: "Possible duplicate", ineligible: "Check eligibility", reopened: "Changed since last run", periodShift: "Different month",
  } as Record<string, string>)[item.bucket] ?? item.bucket;
}

function statusLead(item: GstItem) {
  if (item.bucket==="booksOnly" && item.docType==="crn") return "Tally has a purchase debit note. Check for a supplier credit note against the original invoice, including other periods and different reference numbers.";
  if (item.bucket==="valueDiff" && uncertainBase(item.books)) return "Check the original bill to confirm how much of the expense was taxable.";
  if (doubleTaxable(item)) return "The imported taxable value is about twice GSTR-2B. Compare the original Tally voucher with the invoice before changing either record.";
  if (taxableDiff(item)) return "The taxable amounts differ. Check the imported purchase amounts against the original vouchers before editing Tally.";
  if (isDateOnly(item)) return "The invoice dates differ. Compare both dates with the original invoice.";
  if (item.bucket === "portalOnly") {
    if (!item.g2b) return "Found in the provisional GSTR-2A only. Check the relevant GSTR-2B and other booking periods.";
    if (item.g2b.rcm) return "Compare reverse charge entries with the tax liability, payment and credit records.";
    if (item.docType === "crn") return "Check the original purchase and any adjustment already recorded.";
    return "No corresponding purchase was linked in the selected Tally records. Check other months before booking.";
  }
  return ({
    matched: "The compared fields agree within the matching rules. Eligibility needs a separate check.",
    valueDiff: "Check the highlighted amounts against the supplier invoice. Verify rounding and individual tax ledgers in Tally.",
    booksOnly: "No portal match in the selected months. Check the invoice period, GSTIN and amendments before contacting the supplier.",
    rule37A: "In GSTR-2A but missing from GSTR-2B. Verify filing status separately.",
    duplicate: "Compare the vouchers before making any changes. Multiple entries may refer to the same invoice.",
    ineligible: "Review the restriction and supporting documents before adjusting credit.",
    reopened: "Compare the previous statement with the current record and any amendments.",
    periodShift: "The booking and reporting periods differ. Check whether credit was recorded previously.",
  } as Record<string,string>)[item.bucket] ?? item.reason;
}
function whyShort(item: GstItem) {
  const skipped=item.g2b?.skippedBooking;
  if(skipped) return "Tally excluded voucher "+skipped.voucherNumber+" ("+skipped.partyName+") in "+periodLabel(skipped.period)+" because its GSTIN was missing. Check that voucher before booking.";
  if(item.books && item.gstin?.length===14) return "Tally returned an incomplete GSTIN. Check the original voucher and supplier registration before chasing the supplier.";
  if(item.books?.relatedNotes?.length) return "Tally debit note "+item.books.relatedNotes.map(n=>n.number).join(", ")+" uses this reference. Verify the allocation and corresponding supplier credit note before adjusting GST.";
  if(item.bucket==="booksOnly" && taxOf(item.books)===0) return "No input GST was recorded. Check the tax treatment before treating this as missing credit.";
  if(item.bucket==="periodShift" && issueTypes(item).includes("Amount mismatch")) return "The months differ and the values need review. Compare the taxable base and each GST head with the original.";
  if(item.matchType==="fuzzy" && item.reason.startsWith("Approximate reference")) return item.reason;
  if (item.g2b?.laterBooking) return "Booked in "+periodLabel(item.g2b.laterBooking.period!)+". Excluded from this month’s Tally total. Check the amounts below.";
  if (item.bucket==="valueDiff" && item.books && item.g2b) {
    const diff = delta(taxOf(item.books)!, taxOf(item.g2b)!);
    const link = item.matchType==="fuzzy" ? "Confirm "+item.books.invoiceNo+" and "+item.g2b.invoiceNo+" refer to the same document. " : "";
    return link + (diff ? "Tally GST is "+money(Math.abs(diff)/100)+(diff>0?" higher. ":" lower. ") : "") + statusLead(item);
  }
  const prefix = item.matchType === "fuzzy" ? "Approximate link. Confirm the invoice number. " : "";
  return prefix + statusLead(item);
}
function nextStep(item: GstItem): { label: string; tone: Tone } {
  if (item.g2b?.skippedBooking || item.gstin?.length===14) return {label:"Check GSTIN",tone:"warn"};
  if (item.books?.relatedNotes?.length) return {label:"Check debit note",tone:"warn"};
  if (item.bucket==="periodShift" && issueTypes(item).includes("Amount mismatch")) return {label:"Compare periods and values",tone:"warn"};
  if (item.matchType === "fuzzy") return { label: "Confirm invoice number", tone: "warn" };
  if (item.bucket==="valueDiff" && uncertainBase(item.books)) return { label:"Verify taxable base",tone:"warn" };
  if (taxableDiff(item)) return { label: "Verify taxable value", tone: "warn" };
  if (isDateOnly(item)) return { label: "Verify invoice date", tone: "warn" };
  if (item.bucket === "matched") return { label: "Matched", tone: "ok" };
  if (item.bucket === "portalOnly" && !item.g2b) return { label: "Check GSTR-2B", tone: "info" };
  if (item.g2b?.rcm) return { label: "Review reverse charge", tone: "info" };
  if (item.docType === "crn") return { label: "Check adjustment", tone: "info" };
  if (item.docType === "isd") return { label: "Check ISD credit", tone: "info" };
  if (item.docType === "imp") return { label: "Check bill of entry", tone: "info" };
  return { label: ({ booksOnly: "Check reporting period", rule37A: "Verify filing status", portalOnly: "Check prior bookings",
    duplicate: "Compare vouchers", ineligible: "Review eligibility", reopened: "Review changes", periodShift: "Compare periods",
    valueDiff: "Compare document" } as Record<string,string>)[item.bucket] ?? "Review", tone: "stone" };
}


function NoRun({ onRun }: { onRun?: () => void }) {
  return (
    <Empty
      icon={<Scale className="h-7 w-7" />}
      title="Nothing reconciled yet"
      text="Choose the months above, then run. Bhuleshwar reads your purchases from Tally and checks each invoice against what your suppliers filed."
      action={onRun ? <button onClick={onRun} className={btnPrimary}>Run reconciliation</button> : undefined}
    />
  );
}

// ------------------------------------------------------------------ overview
export function scopeRun(run: GstRun, months: string[]): GstRun {
  const on = months.filter((p) => run.run.periods.includes(p));
  if (!on.length || on.length === run.run.periods.length) return run;
  const items = monthlyItems(run.items,on);
  const taxOf = (i: GstItem) => (i.books ? i.books.tax.cgst + i.books.tax.sgst + i.books.tax.igst + i.books.tax.cess : 0);
  const availOf = (i: GstItem) => (i.g2b && i.g2b.itcAvailable !== "N" ? i.g2b.tax.cgst + i.g2b.tax.sgst + i.g2b.tax.igst + i.g2b.tax.cess : 0);
  const sum = (f: (i: GstItem) => number) => Math.round(items.reduce((s, i) => s + f(i), 0) * 100) / 100;
  const claimed = sum(taxOf);
  const portalItems = run.items.filter(i => i.g2b && on.includes(i.g2b.period ?? i.period));
  const available = Math.round(portalItems.reduce((a,i) => a + availOf(i), 0)*100)/100;
  const t = run.run.totals;
  const suppliers = t.suppliers.map((s) => {
    const mine = items.filter((i) => i.gstin === s.gstin);
    return { ...s, invoices: mine.length, exceptions: mine.filter((i) => i.bucket !== "matched").length,
      claimed: Math.round(mine.reduce((a, i) => a + taxOf(i), 0)), available: Math.round(portalItems.filter(i => i.gstin === s.gstin).reduce((a, i) => a + availOf(i), 0)),
      atRisk: Math.round(mine.reduce((a, i) => a + i.atRisk, 0)) };
  }).filter((s) => s.invoices > 0);
  return {
    ...run, items, portalItems, relatedItems: relatedReports(run.items,items,on),
    run: { ...run.run, periods: [...on].sort(), totals: { ...t,
      summary: { ...t.summary, totalInvoices: items.length, claimed, available, gap: claimed - available, atRisk: sum((i) => i.atRisk), awaitedTax: sum((i) => (i.flags.includes("awaited") ? i.atRisk : 0)), expiringSoon: 0 },
      buckets: t.buckets.map((b) => ({ ...b, count: items.filter((i) => i.bucket === b.id).length })).filter((b) => b.count > 0),
      filed: t.filed.filter((f) => on.includes(f.period)), suppliers } },
  };
}

// Lakh / crore for big amounts, whole rupees below a lakh.
const short = (n: number) => (Math.abs(n) >= 1e5 ? inrShort(n) : rs(n));

function UnlinkedSuppliers({ items, onOpen }: { items: GstItem[]; onOpen: (id: string, gstin?: string) => void }) {
  type Sort = "name" | "count" | "amount";
  const [sort, setSort] = useState<{ key: Sort; asc: boolean }>({ key: "amount", asc: false });
  const [expanded, setExpanded] = useState(false);
  const suppliers = new Map<string, { name: string; gstin: string; amount: number; count: number }>();
  for (const item of items) {
    const row = suppliers.get(item.gstin) ?? { gstin: item.gstin, name: nameOf(item) || item.gstin, amount: 0, count: 0 };
    row.count++;
    row.amount += taxOf(item.books) ?? 0;
    suppliers.set(item.gstin, row);
  }
  if (!suppliers.size) return null;
  const rows = [...suppliers.values()].sort((a,b) => {
    const cmp = sort.key === "name" ? a.name.localeCompare(b.name) : a[sort.key] - b[sort.key];
    return (sort.asc ? cmp : -cmp) || a.gstin.localeCompare(b.gstin);
  });
  const columns = [["name", "Supplier"], ["count", "Records"], ["amount", "GST in Tally"]] as const;
  return (
    <section className={`${card} overflow-hidden`}>
      <header className="flex flex-wrap items-center justify-between gap-2 px-4 py-4 sm:px-6">
        <h2 className="text-[16px] font-semibold tracking-tight">Suppliers with unlinked records <span className="ml-1 text-sm font-normal text-stone-500">({rows.length})</span></h2>
        {rows.length > 5 && <button className={overviewLink} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? "Show top 5" : `Show all ${rows.length}`} <ChevronDown className={expanded ? "size-4 rotate-180" : "size-4"} />
        </button>}
      </header>
      <table className="w-full table-fixed text-left text-[13px] tabular-nums">
        <thead className="bg-[#f8f7f4] text-[12px] text-stone-600">
          <tr>{columns.map(([key, label]) => (
            <th key={key} aria-sort={sort.key === key ? sort.asc ? "ascending" : "descending" : "none"}
              className={key === "name" ? "pl-4 sm:pl-6" : key === "count" ? "w-[76px] text-right sm:w-1/5" : "w-[113px] pr-3 text-right sm:w-[28%] sm:pr-6"}>
              <button className="inline-flex items-center gap-1 py-2 font-medium hover:text-black" onClick={() => setSort({ key, asc: key === sort.key ? !sort.asc : key === "name" })}>
                {label}{sort.key === key ? <ArrowDown className={sort.asc ? "size-3 rotate-180" : "size-3"} /> : <ArrowUpDown className="size-3 opacity-60" />}
              </button>
            </th>
          ))}</tr>
        </thead>
        <tbody className="divide-y divide-stone-100">
          {rows.slice(0, expanded ? rows.length : 5).map(row => (
            <tr key={row.gstin} className="group cursor-pointer hover:bg-[#f6faf8]" onClick={() => onOpen("g:chase",row.gstin)}>
              <td className="py-3 pl-4 sm:pl-6"><button className="text-left font-medium [overflow-wrap:anywhere] group-hover:underline" aria-label={`View ${row.name} records`}>{row.name}</button></td>
              <td className="text-right text-stone-600">{row.count}</td>
              <td className="pr-3 text-right text-[12px] font-semibold sm:pr-6 sm:text-[13px]"><span title={money(row.amount)}>{rs(row.amount)}</span><ChevronRight className="ml-2 hidden size-4 text-stone-400 sm:inline" /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

const overviewLink = "inline-flex items-center gap-1 text-[12.5px] font-medium text-[#14634f] hover:underline focus-visible:outline-offset-4";

export function OverviewView({ run, skipped, wholeRun, onOpen, onRun }: { run: GstRun | null; skipped: number; wholeRun: boolean; onOpen: (bucket?: string, gstin?: string) => void; onRun: () => void }) {
  if (!run) return <NoRun onRun={onRun} />;
  const items = run.items;
  const figures = sourceFigures(run);
  const inTally = figures.books.total/100;
  const in2B = figures.portal.total/100;
  const in3B = figures.return3B ? figures.return3B.net/100 : undefined;
  const linked = items.filter(i => i.books && i.g2b);
  const passed = linked.filter(i => i.bucket === "matched").length;
  const books = items.filter(i => i.books);
  const cross = linked.filter(crossMonth).length;
  const open = items.filter(needsReview);
  const tests = items.filter(isTestEntry).length;
  const segments = [
    { label: "Matched", count: passed, color: "#157058" },
    { label: "Linked for review", count: linked.length - passed, color: "#dfad54" },
    { label: "No 2B link", count: books.length - linked.length, color: "#adb5bd" },
  ];
  const rowsFor = (id: string) => open.filter(i => groupOf(i.bucket)?.id === id);
  const amounts = rowsFor("g:amounts");
  const unlinked = rowsFor("g:chase");
  const entries = rowsFor("g:books");
  const timing = rowsFor("g:timing");
  const portalGroups = new Map<string, number>();
  for (const i of entries) {
    const label = !i.g2b ? "2A only" : i.docType === "crn" ? "credit notes" : i.g2b.rcm ? "reverse charge" : i.docType === "inv" ? "invoices" : "other documents";
    portalGroups.set(label, (portalGroups.get(label) ?? 0) + 1);
  }
  const taxable = amounts.filter(taxableDiff).length;
  const earlier = unlinked.filter(i => i.books?.invoiceDate && i.books.invoiceDate.slice(0,7) < i.period).length;
  const tasks = [
    { id: "g:amounts", icon: Scale, tint: "bg-[#fff3dc] text-[#935907]", count: amounts.length,
      title: taxable && taxable === amounts.length ? "Verify imported taxable values" : "Compare amounts and dates",
      hint: taxable ? `${taxable} taxable values differ. Check the import before editing Tally.` : "Compare each tax component and the original document date." },
    { id: "g:chase", icon: CalendarDays, tint: "bg-[#edf3fb] text-[#385c8b]", count: unlinked.length,
      title: "Check reporting periods", hint: earlier ? `${earlier} records have earlier dates. Check prior returns first.` : "Check other return periods and amendments before contacting suppliers." },
    { id: "g:books", icon: BookOpen, tint: "bg-[#e6f4ee] text-[#18614f]", count: entries.length,
      title: "Check for existing bookings", hint: entries.every(i => i.bucket === "portalOnly") ? Array.from(portalGroups, ([label, n]) => ({label,n})).sort((a,b) => b.n-a.n).map(({label,n}) => `${n} ${label}`).join(" · ") : "Check prior bookings, adjustments and eligibility." },
    { id: "g:timing", icon: CalendarDays, tint: "bg-stone-100 text-stone-600", count: timing.length,
      title: "Compare months", hint: "The booking and reporting months differ." },
  ].filter(t => t.count);
  return (
    <div className="space-y-4 pb-10 text-[#242922] tabular-nums">
      <section className={`${card} overflow-hidden`}>
        <div className="grid md:grid-cols-2">
          <div className="min-w-0 p-5 sm:p-6">
            <h2 className="text-[15px] font-semibold">Tally records linked to GSTR-2B</h2>
            <div className="mt-3 flex flex-wrap items-baseline gap-x-3">
              <strong className="text-[38px] font-semibold leading-tight tracking-tight">{books.length ? (100*linked.length/books.length).toFixed(1)+"%" : "—"}</strong>
              <span className="text-sm text-stone-600">{linked.length} of {books.length} records</span>
            </div>
            <div aria-hidden className="mt-4 flex h-3 gap-0.5 overflow-hidden rounded bg-stone-100">
              {segments.filter(s => s.count).map(s => <div key={s.label} style={{flex: s.count, background: s.color}} />)}
            </div>
            <div className="mt-3 flex flex-wrap justify-between gap-2 text-[12px] text-stone-600">
              {segments.map(s => <span key={s.label} className="flex items-center gap-1.5"><i className="size-2 rounded-sm" style={{background:s.color}}/><b className="text-stone-900">{s.count}</b>{s.label}</span>)}
            </div>
            {cross > 0 && <button className={overviewLink+" mt-3"} onClick={()=>onOpen("cross")}>{cross} linked to another GSTR-2B month <ArrowRight className="size-4"/></button>}
          </div>
          <div className="min-w-0 border-t border-stone-200 bg-[#fafaf7] p-5 sm:p-6 md:border-l md:border-t-0">
            <h2 className="mb-3 text-[15px] font-semibold">GST amounts by source</h2>
            <dl className="space-y-2.5 text-[13px] text-stone-600">
              {([["Tally · GST after debit notes", inTally], ["GSTR-2B · GST excluding reverse charge", in2B], ["GSTR-3B · net ITC", in3B]] as const).map(([label,n]) =>
                <div key={label} className="flex items-baseline justify-between gap-3 last:border-t last:border-stone-200 last:pt-2.5">
                  <dt>{label}</dt><dd className="whitespace-nowrap text-[16px] font-semibold text-stone-900" title={money(n)}>{n === undefined ? "Incomplete" : short(n)}</dd>
                </div>)}
            </dl>
            <p className="mt-3 text-xs leading-relaxed text-stone-600">These totals cover different records. A difference alone doesn’t show missed or excess credit.</p>
          </div>
        </div>
        <CalculationDetails key={run.run.periods.join()} figures={figures} run={run} wholeRun={wholeRun}
          onCross={()=>onOpen("cross")}/>
      </section>
      <section className={`${card} overflow-hidden`}>
        <header className="flex flex-wrap items-center justify-between gap-2 px-4 py-4 sm:px-6">
          <h2 className="text-[16px] font-semibold tracking-tight">{open.length ? "Review priorities" : "No open reviews"}</h2>
          {open.length > 0 && <button className={overviewLink} onClick={()=>onOpen("needs")}>View all {open.length} records <ArrowRight className="size-4"/></button>}
        </header>
        {tasks.map(t => <button key={t.id} onClick={()=>onOpen(t.id)} className="grid w-full grid-cols-[auto_minmax(0,1fr)_auto_auto] items-center gap-2 border-t border-stone-100 px-4 py-3 text-left hover:bg-[#fafaf7] sm:gap-4 sm:px-6">
          <span className={`grid size-9 place-items-center rounded-lg ${t.tint}`}><t.icon className="size-[18px]"/></span>
          <span><span className="block text-[13.5px] font-semibold">{t.title}</span><span className="mt-0.5 block text-[12.5px] leading-relaxed text-stone-600">{t.hint}</span></span>
          <span className="text-sm font-semibold">{t.count}<span className="hidden text-[12px] font-normal text-stone-500 sm:inline"> records</span></span>
          <ChevronRight className="size-4 text-stone-500"/>
        </button>)}
      </section>
      <UnlinkedSuppliers items={unlinked} onOpen={onOpen} />
      {(skipped > 0 || tests > 0) && (
        <p className="flex items-start gap-2 px-1 text-[12.5px] text-[#6b6157]"><Info className="mt-0.5 h-3.5 w-3.5 flex-none" />
          <span>{skipped > 0 && <>{skipped} Tally voucher{skipped === 1 ? " was" : "s were"} left out because the supplier has no GSTIN in Tally. </>}
            {tests > 0 && <>{tests} test entr{tests === 1 ? "y" : "ies"} found in Tally. <button onClick={() => onOpen("all", "TEST")} className="font-medium text-[#3d3530] underline decoration-dotted underline-offset-2">See {tests === 1 ? "it" : "them"}</button></>}</span>
        </p>
      )}
    </div>
  );
}

const TONE_EDGE_COLOR: Record<Tone, string> = { ok: "border-l-[#34a172]", warn: "border-l-[#d9a23b]", bad: "border-l-[#c4504a]", info: "border-l-[#3b8fc4]", stone: "border-l-[#b8ac9a]" };

// ------------------------------------------------------------------- compare
const money = (n: number | undefined) => (n === undefined ? "—" : `₹${Number(n).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const sameDate = (a?: string, b?: string) => !a || !b || fmtDate(a) === fmtDate(b);
type Side = NonNullable<GstSide>;
const ROWS: { label: string; get: (s: Side) => number; total?: boolean; optional?: boolean }[] = [
  { label: "Taxable value", get: (s) => s.tax.taxable },
  { label: "CGST", get: (s) => s.tax.cgst },
  { label: "SGST", get: (s) => s.tax.sgst },
  { label: "IGST", get: (s) => s.tax.igst },
  { label: "Cess", get: (s) => s.tax.cess, optional: true },
  { label: "Total GST", get: (s) => s.tax.cgst + s.tax.sgst + s.tax.igst + s.tax.cess, total: true },
];

// Tally against the supplier's filing. Whatever differs is coloured and listed above the grid,
// so the reader never has to compare numbers by eye.
function CompareGrid({ item: original }: { item: GstItem }) {
  const item = original.g2b?.laterBooking ? {...original,books:original.g2b.laterBooking} : original;
  const portal = item.g2b ?? item.g2a;
  const base = item.books?.raw?.baseReview;
  const rate = rateSource(item);
  const rates = portalRates(rate.side);
  const portalName = item.g2b ? "GSTR-2B" : "GSTR-2A";
  const differs = (a?: number, b?: number) => a !== undefined && b !== undefined && Math.abs(a - b) >= 0.005;
  // 2A is only worth a column when it tells a different story from 2B.
  const a2Differs = !!item.g2b && !!item.g2a && (!sameDate(item.g2b.invoiceDate, item.g2a.invoiceDate) || ROWS.some((r) => differs(r.get(item.g2b!), r.get(item.g2a!))));
  // When only 2A has it, show the empty 2B column too: that gap is the whole problem.
  const cols: [string, GstSide][] = item.g2b
    ? [["Tally", item.books], ["GSTR-2B", item.g2b], ...(a2Differs ? [["GSTR-2A", item.g2a] as [string, GstSide]] : [])]
    : [["Tally", item.books], ["GSTR-2B", null], ...(item.g2a ? [["GSTR-2A", item.g2a] as [string, GstSide]] : [])];
  const both = !!item.books && !!portal;
  const times = timesBooked(item);
  const valueOf = (name: string, side: Side, r: (typeof ROWS)[number]) =>
    name==="Tally" && r.label==="Taxable value" && uncertainBase(side) ? undefined : r.get(side) * (name === "Tally" ? times : 1);
  const rows = ROWS.filter((r) => !r.optional || cols.some(([, s]) => s && r.get(s) > 0));
  // The matching rules test each GST component separately, even for the total row.
  const componentAlert = !!item.books && !!portal && (["cgst","sgst","igst","cess"] as const).some(
    key => exceedsTolerance(item, item.books!.tax[key]*times, portal.tax[key])
  );
  const amountAlert = (total:boolean | undefined, a?:number, b?:number) =>
    a!==undefined && b!==undefined && (total ? componentAlert : exceedsTolerance(item,a,b));
  const dateDiff = both && !sameDate(item.books!.invoiceDate, portal!.invoiceDate);
  const grid = { gridTemplateColumns: `112px repeat(${cols.length}, minmax(145px,1fr))${both ? " minmax(145px,0.9fr)" : ""}` };
  const cell = "px-3 py-2";
  return (
    <div>
      {item.books && <div className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-stone-600">
        <span>Booked in Tally · {bookingDate(item.books)}</span>
        {uncertainBase(item.books) && <strong className="text-amber-900">Taxable base unverified</strong>}
      </div>}
      {item.books?.raw?.partyAmount!=null && <p className="mb-2 text-xs text-stone-700">
        Tally party amount {money(item.books.raw.partyAmount)}
      </p>}
      {item.books && uncertainBase(item.books) && !taxOf(item.books) && <p className="mb-2 text-xs text-stone-700">
        No GST recorded. Check the original voucher for the purchase amount and tax treatment.
      </p>}
      {base && <div className="mb-2 space-y-1 text-xs text-stone-700">
        <p>{item.books?.baseEvidence ? "Tally base" : "Check Tally expenses"} · {[base.purchaseBase,...base.costs].filter(Boolean).map(c=>money(c)).join(" + ")}
          {!item.books?.baseEvidence && portal && base.candidate>0 && <> · If fully taxable, {deltaText(delta(base.candidate,portal.tax.taxable))} vs {portalName}</>}
        </p>
        {rates.length>0 && <p>{rate.name} · {rates.map(r=>money(r.base)+" at "+r.rate+"%").join(" + ")}</p>}
        {!item.books?.baseEvidence && <p>Confirm taxable charges and GST rates on the original invoice.</p>}
      </div>}
      {crossMonth(item) && <p className="mb-2 text-[13px] font-medium text-[#15614f]">Linked to {periodLabel(item.g2b!.period!)} GSTR-2B · Booked in {periodLabel(item.books?.period ?? item.g2b!.laterBooking!.period!)} Tally</p>}
      <div className="space-y-2 text-[13px] sm:hidden">
        {cols.map(([name,side])=><div key={name} className="flex flex-wrap justify-between gap-x-3 rounded-lg bg-stone-50 px-3 py-2">
          <strong>{name}</strong>
          {side ? <div className="min-w-0 break-all text-right">
            <p>{side.invoiceNo} · {fmtDate(side.invoiceDate)}</p>
            {name==="Tally" && times>1 && <p>{times} bookings · {andList(dupVouchers(item))}</p>}
            {name==="Tally" && times===1 && side.voucherNumber && side.voucherNumber!==side.invoiceNo && <p>Voucher {side.voucherNumber}</p>}
          </div> : <span>Not linked</span>}
        </div>)}
        {rows.map(r=>{
          const base=item.books ? valueOf("Tally",item.books,r) : undefined;
          const other=portal ? r.get(portal) : undefined;
          if (r.label!=="Taxable value" && !r.total && !cols.some(([,s])=>s && r.get(s)!==0)) return null;
          return <div key={r.label} className="border-t border-stone-200 py-2 tabular-nums">
            <div className="mb-1 flex flex-wrap justify-between font-semibold">
              <span>{r.label}</span>
              {base!==undefined && other!==undefined && <span className={amountAlert(r.total,base,other) ? "text-amber-900" : "text-stone-600"}>{deltaText(delta(base,other))}</span>}
            </div>
            {cols.map(([name,s])=>s && <div key={name} className="flex justify-between text-stone-600"><span>{name}</span><span>{valueOf(name,s,r)===undefined ? "Unverified" : money(valueOf(name,s,r))}</span></div>)}
          </div>;
        })}
        {both && <p className="text-xs text-stone-500">Difference = Tally − {portalName}</p>}
      </div>
      <div className="hidden sm:block overflow-x-auto rounded-[10px] border border-[#ece6dc] text-[12.5px] tabular-nums">
        <div className="grid bg-[#f7f4ef] text-[12px] font-semibold text-[#3d3530]" style={grid}>
          <div className={`${cell} border-b border-[#e0d8cc]`} />
          {cols.map(([name, side]) => <div key={name} className={`${cell} border-b border-l border-[#e0d8cc] text-right ${side ? "" : "text-[#b5a99a]"}`}>{side ? (name === "Tally" && times > 1 ? `Tally (booked ${times}×)` : name) : `${name} · No link`}</div>)}
          {both && <div className={`${cell} border-b border-l border-[#e0d8cc] text-right`} title={`Tally minus ${portalName}. Plus means the Tally amount is higher.`}>Difference<span className="block text-[11.5px] font-normal text-[#6b6157]">(Tally − {portalName.replace("GSTR-", "")})</span></div>}
        </div>
        <div className="grid border-b border-[#ece6dc]" style={grid}>
          <div className={`${cell} text-[#6b6157]`}>Document</div>
          {cols.map(([name, side]) => (
            <div key={name} className={`${cell} text-right`}>{side ? <>
              <div className="break-all text-[#1a1a1a]">{side.invoiceNo}</div>
              <div className={name !== "Tally" && dateDiff ? "font-semibold text-[#991b1b]" : "text-[#6b6157]"}>{fmtDate(side.invoiceDate)}</div>
              {name === "Tally" && (times > 1 && dupVouchers(item).length > 1
                ? <div className="font-semibold text-[#991b1b]">Vouchers {andList(dupVouchers(item))}</div>
                : side.voucherNumber && side.voucherNumber!==side.invoiceNo && <div className="text-[#6b6157]">Voucher {side.voucherNumber}</div>)}
            </> : <span className="text-[#b5a99a]">—</span>}</div>
          ))}
          {both && <div className={`${cell} text-right ${dateDiff ? "font-semibold text-[#991b1b]" : "text-[#b5a99a]"}`}>{dateDiff ? "Date" : "—"}</div>}
        </div>
        {rows.map((r, row) => {
          const base = item.books ? valueOf("Tally", item.books, r) : undefined;
          const other = portal ? r.get(portal) : undefined;
          const gap = base!==undefined && other!==undefined ? delta(base,other) : undefined;
          return (
            <div key={r.label} className={`grid ${r.total ? "border-t border-[#e0d8cc] bg-[#fbfaf8] font-semibold" : row % 2 ? "bg-[#fdfcfa]" : ""}`} style={grid}>
              <div className={`${cell} ${r.total ? "text-[#1a1a1a]" : "text-[#6b6157]"}`}>{r.label}</div>
              {cols.map(([name, side], i) => {
                const value = side ? valueOf(name, side, r) : undefined;
                const diff = i > 0 && amountAlert(r.total,base,value);
                return <div key={name} className={`${cell} text-right ${diff ? "font-semibold text-[#1a1a1a]" : side ? "text-[#1a1a1a]" : "text-[#b5a99a]"}`}>{side && value===undefined ? "Unverified" : money(value)}</div>;
              })}
              {both && <div className={`${cell} text-right ${gap && amountAlert(r.total,base,other) ? "bg-[#fef2f2] font-semibold text-[#991b1b]" : gap ? "text-stone-600" : "text-[#b5a99a]"}`}>{gap===undefined ? "—" : deltaText(gap)}</div>}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function ItemDrawer({ item, candidate, run, scope, onClose, onSaved, onStep, onPreview }: { onPreview?:PreviewDecision; candidate?:GstItem; item: GstItem | null; run: GstRun; scope: GstScopeInput; onClose: () => void; onSaved: () => Promise<void>; onStep?: { go: (d: -1 | 1) => void; pos: number; total: number } }) {
  const [note, setNote] = useState(item?.decision?.note ?? "");
  const [saving, setSaving] = useState("");
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  
  // Up and down arrows walk through the list, like an inbox.
  useEffect(() => {
    if (!item || !onStep || saving) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === "INPUT") return;
      if (e.key === "ArrowDown" && onStep.pos < onStep.total) { e.preventDefault(); onStep.go(1); }
      if (e.key === "ArrowUp" && onStep.pos > 1) { e.preventDefault(); onStep.go(-1); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [item, onStep, saving]);

  async function decide(decision: "accept"|"hold"|"reopen") {
    if (!item) return;
    if (onPreview) { onPreview(item.key,decision,note); onClose(); return; }
    setSaving(decision); setError("");
    try {
      await gstCall("POST", "/api/gst/decisions", scope, { itemKey: item.key, runId: run.run.id, decision, note });
      try { await onSaved(); }
      catch { setError("Review saved. Reload the page to see the updated list."); }
    } catch (e) { setError(e instanceof Error ? e.message : "Could not save the decision."); } finally { setSaving(""); }
  }

  if (!item) return null;

  const swap = item.bucket==="valueDiff" && !!candidate;
  const other = swap ? candidate.g2b : candidate?.books ?? candidate?.g2b;
  const canReview = item.bucket!=="matched" && run.run.periods.includes(item.period) && (scope.connectionId!=="local-snapshot" || !!onPreview);
  return (
    <Drawer open onClose={onClose} title={nameOf(item) || "Supplier name not in Tally"}
      subtitle={item.gstin
        ? <button type="button" title="Copy GSTIN" onClick={() => { navigator.clipboard?.writeText(item.gstin).then(() => setCopied(true), () => undefined); }} className="inline-flex items-center gap-1.5 rounded text-[#6b6157] hover:text-[#1a1a1a] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#c9a86a]">{item.gstin}{copied ? <Check className="h-3 w-3 text-[#065f46]" /> : <Copy className="h-3 w-3" />}</button>
        : "No GSTIN"}
      badges={item.decision ? <Pill>{decisionName(item)}</Pill> : undefined}
      footer={(
        <div className="space-y-2.5">
          {error && <Alert tone="bad">{error}</Alert>}
          {canReview && <div className="space-y-1.5">
            <input aria-label="Review note" value={note} onChange={e=>setNote(e.target.value)} maxLength={1000} placeholder="Optional review note" className={inputCls+" w-full"}/>
            <p className="text-xs text-stone-600">{onPreview ? "Preview only · Changes reset on reload." : scope.connectionId==="demo" ? "Demo only · Changes reset on reload." : "Saved for your team. Tally and GST returns stay unchanged."}</p>
          </div>}
          <div className="flex flex-wrap items-center justify-between gap-2">
            {onStep && onStep.total>1 && <span className="flex items-center gap-2 text-[12px] text-[#6b6157]">
              <button title="Previous (↑)" disabled={!!saving || onStep.pos <= 1} onClick={() => onStep.go(-1)} className={btn}><ChevronLeft className="h-3.5 w-3.5" />Previous</button>
              <span className="tabular-nums">{onStep.pos} of {onStep.total}</span>
              <button title="Next (↓)" disabled={!!saving || onStep.pos >= onStep.total} onClick={() => onStep.go(1)} className={btn}>Next<ChevronRight className="h-3.5 w-3.5" /></button>
            </span>}
            <span className="ml-auto flex flex-wrap items-center justify-end gap-2">
              {canReview && <>
                {item.decision && item.decision.decision!=="reopen" && <button disabled={!!saving} onClick={()=>decide("reopen")} className={btn}>Reopen</button>}
                {!isDecided(item) && <>
                  <button disabled={!!saving} onClick={()=>decide("hold")} className={btn}>{item.decision?.decision==="hold"?"Update hold":"Hold"}</button>
                  <button disabled={!!saving} onClick={()=>decide("accept")} className={btnPrimary}>Mark reviewed</button>
                </>}
              </>}
            </span>
          </div>
        </div>
      )}>
      {(() => {
        const step = nextStep(item);

        const flags = [
          ({ crn: item.books || item.g2b?.laterBooking ? (item.g2b || item.g2a ? "Tally debit note · Supplier credit note" : "Tally debit note") : "Supplier credit note", dbn: "Supplier debit note", imp: "Import", isd: "ISD credit" } as Record<string, string>)[item.docType],
          item.flags.includes("rcm") ? "Reverse charge" : "",
          item.flags.includes("amended") ? "Check amendment history" : "",
        ].filter(Boolean);
        return (
          <section className={`rounded-lg border-l-[3px] bg-[#fbfaf8] px-4 py-3 ${TONE_EDGE_COLOR[step.tone]}`}>
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5">
              <h3 className={`text-[15px] font-semibold ${TONE_TEXT[step.tone]}`}>{swap ? "Possible invoice number swap" : other ? "Check possible match" : step.label}</h3>
              <span className="text-[13px] font-medium">{item.invoiceNo}</span>
            </div>
            <div className="mt-1 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 text-[12.5px] text-[#3d3530]">
              <p>{swap && other ? <>Tally {item.invoiceNo} agrees with GSTR-2B {other.invoiceNo} on date and taxable value, and the reverse also holds. Check both original invoices. The comparison below uses the recorded numbers.</> : other ? <>{candidate?.gstin!==item.gstin ? <>GSTIN differs ({item.gstin} vs {candidate?.gstin}). Verify the supplier on both originals.</> : item.docType==="crn" ? "Similar amounts on another note. Check the original adjustment and date." : "Same GSTIN and date. Amounts are within ₹1 per tax head and taxable value."} Compare the original with {candidate?.books ? "Tally" : "GSTR-2B"} <strong>{other.invoiceNo}</strong> ({money(taxOf(other))} GST) before editing or booking. These records are still separate.</> : whyShort(item)}{flags.length ? <span className="text-[#6b6157]"> ({flags.join(", ")})</span> : null}</p>

            </div>
          </section>
        );
      })()}
      <div className="mt-4" />
      <CompareGrid item={item} />
      <SupplierEvidence key={run.run.id+item.key} runId={run.run.id} item={item} scope={scope} preview={!!onPreview} />
      {item.decision && (
        <p className="mt-4 rounded-lg border border-[#ece6dc] bg-[#fbfaf8] px-3 py-2 text-[11.5px] text-[#3d3530]">
          <b>{decisionName(item)}</b> by {item.decision.decided_by_name ?? "someone"} · {ago(item.decision.decided_at)}
          {item.decision.note ? <span className="block pt-0.5 text-[#3d3530]">“{item.decision.note}”</span> : null}
        </p>
      )}
    </Drawer>
  );
}

// --------------------------------------------------------------------- table
const PAGE = 50;
type PreviewDecision = (key:string, decision:"accept"|"hold"|"reopen", note:string)=>void;
const deltaText = (n:number) => (n>0 ? "+" : n<0 ? "−" : "") + money(Math.abs(n)/100);
const cents = (n:number) => Math.round(n*100);
const delta = (a:number,b:number) => cents(a)-cents(b);
const doubleTaxable = (item:GstItem) => taxableDiff(item) && !!item.books && !!item.g2b &&
  item.g2b.tax.taxable > 0 && Math.abs(delta(item.books.tax.taxable,2*item.g2b.tax.taxable)) <= 100;
function bookingDate(side: Side) {
  return side.raw?.voucherDate ? fmtDate(side.raw.voucherDate) : side.period ? periodLabel(side.period) : "Date unavailable";
}
const decisionName = (i:GstItem) => i.decision?.decision==="accept" ? "Reviewed" : DECISION_LABEL[i.decision?.decision ?? ""];

function InvoiceRow({item:i,candidate,open}:{item:GstItem;candidate?:GstItem;open:()=>void}) {
  const a=i.books ?? i.g2b?.laterBooking, b=i.g2b ?? i.g2a;
  const books = a ? taxOf(a)!*timesBooked(i) : undefined;
  const portal = taxOf(b);
  const gap = books!==undefined && portal!==undefined ? delta(books,portal) : undefined;
  const voucher = a?.voucherNumber && a.voucherNumber!==i.invoiceNo ? a.voucherNumber : null;
  const status = statusOf(i);
  const context = crossMonth(i) ? "Tally "+periodLabel(a!.period!)+" · 2B "+periodLabel(i.g2b!.period!)
    : isDateOnly(i) ? "2B "+fmtDate(i.g2b?.invoiceDate)
    : i.matchType==="fuzzy" ? "Approximate link" : "";
  const issue = candidate && candidate.gstin!==i.gstin ? "Check GSTIN" : taxableDiff(i) ? "Taxable value "+deltaText(delta(a!.tax.taxable,i.g2b!.tax.taxable)) : status;
  const review = i.decision && i.decision.decision!=="reopen" ? decisionName(i) : null;
  const source = i.g2b ? "2B" : i.g2a ? "2A" : "Portal";
  return <button type="button" onClick={open}
    className="inv-row group grid w-full min-w-0 items-center gap-x-3 gap-y-2 border-t border-stone-100 px-4 py-3 text-left text-[13px] text-stone-800 hover:bg-[#faf8f4] focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-emerald-700">
    <span className="inv-supplier min-w-0">
      <span className="block [overflow-wrap:anywhere] font-semibold" title={nameOf(i)}>{nameOf(i)||i.gstin||"Unknown supplier"}</span>
      {nameOf(i) && <span className="block truncate text-xs text-stone-500">{i.gstin}</span>}
    </span>
    <span className="inv-document min-w-0">
      <span className="block [overflow-wrap:anywhere] font-medium" title={i.invoiceNo}>{i.invoiceNo||"No document number"}</span>
      <span className="block text-xs text-stone-500">{fmtDate(i.invoiceDate)}</span>
      {a && (a.raw?.voucherDate ? a.raw.voucherDate!==i.invoiceDate : a.period && a.period!==i.invoiceDate?.slice(0,7)) &&
        <span className="block text-xs text-stone-600">Booked {bookingDate(a)}</span>}
      {voucher && <span className="block truncate text-xs text-stone-500" title={voucher}>Voucher {voucher}</span>}
    </span>
    <span className="inv-issue min-w-0">
      <span className={"font-medium "+(i.bucket==="matched"?"text-emerald-800":taxableDiff(i)?"text-amber-900":"text-stone-800")}>{issue}</span>
      {candidate && <span className="block text-xs text-amber-900">{i.bucket==="valueDiff" ? "Possible swap with 2B "+candidate.g2b?.invoiceNo : "Possible "+(candidate.books ? "Tally" : "2B")+" match · "+candidate.invoiceNo}</span>}
      {context && <span className="block text-xs text-stone-600">{context}</span>}
      {review && <span className="mt-1 block w-fit whitespace-nowrap rounded bg-stone-100 px-1.5 py-0.5 text-xs">{review}</span>}
    </span>
    <span className="inv-value tabular-nums"><span className="inv-label">Tally</span>{money(books)}</span>
    <span className="inv-value tabular-nums"><span className="inv-label">{source}</span>{money(portal)}
      {source==="2A" && <span className="inv-desktop block text-xs text-stone-500">2A only</span>}
    </span>
    <span className={"inv-value tabular-nums "+(gap?"font-medium text-amber-900":"text-stone-500")}>
      <span className="inv-label">GST diff.</span>{gap===undefined?"—":deltaText(gap)}
    </span>
    <ChevronRight className="inv-arrow size-4 text-stone-400 group-hover:text-stone-800"/>
  </button>;
}

function ItemTable({run,items,scope,onChanged,onPreview}:{
  run:GstRun; items:GstItem[]; scope:GstScopeInput; onChanged:()=>Promise<void>; onPreview?:PreviewDecision;
}) {
  const [index,setIndex] = useState<number|null>(null);
  const [page,setPage] = useState(1);
  const list = useRef<HTMLDivElement>(null);
  const hints = useMemo(()=>possibleReferences(run.items),[run.items]);
  const pages = Math.ceil(items.length/PAGE);
  const current = Math.min(page,pages);
  if (!items.length) return <Empty icon={<ClipboardCheck className="size-6"/>} title="No matching records" text="Try another filter or clear your search."/>;
  const start = (current-1)*PAGE;
  const selected = index===null ? null : items[index];
  function changePage(next:number) {
    setPage(next);
    list.current?.scrollTo({top:0});
    if ((list.current?.getBoundingClientRect().top ?? 0)<0) list.current?.scrollIntoView({block:"start"});
  }
  return <>
    <div className="inv-table overflow-hidden rounded-xl border border-[#ded8d0] bg-white">
      <div ref={list} className="inv-scroll scroll-mt-28">
        <div className="inv-row inv-desktop sticky top-0 z-10 grid items-center gap-3 bg-[#f7f4ef] px-4 py-3 text-xs font-semibold text-stone-600">
          <span>Supplier</span><span>Document</span><span>Review reason</span>
          <span className="text-right">Tally GST</span><span className="text-right">Portal GST</span>
          <span className="text-right" title="Tally minus portal · GSTR-2B unless marked 2A">GST diff.</span><span/>
        </div>
        {items.slice(start,start+PAGE).map((item,n)=><InvoiceRow key={item.key+"-"+n} item={item} candidate={hints.get(item)} open={()=>setIndex(start+n)}/>)}
      </div>
      {pages>1 && <div className="flex flex-wrap items-center justify-between gap-2 border-t border-stone-200 bg-[#fbfaf8] px-3 py-2 text-xs">
        <span>{start+1}–{Math.min(start+PAGE,items.length)} of {items.length}</span>
        <span className="flex items-center gap-2">
          <button aria-label="Previous page" disabled={current===1} onClick={()=>changePage(current-1)} className={btn}><ChevronLeft size={14}/></button>
          {current} / {pages}
          <button aria-label="Next page" disabled={current===pages} onClick={()=>changePage(current+1)} className={btn}><ChevronRight size={14}/></button>
        </span>
      </div>}
    </div>
    {selected && index!==null && <ItemDrawer candidate={hints.get(selected)} key={selected.key} item={selected} run={run} scope={scope} onPreview={onPreview}
      onClose={()=>setIndex(null)} onSaved={async()=>{await onChanged();setIndex(null);}}
      onStep={{go:d=>{const next=index+d;if(items[next]){setIndex(next);if(Math.floor(next/PAGE)!==current-1)changePage(Math.floor(next/PAGE)+1);}},pos:index+1,total:items.length}}/>}
  </>;
}

// ------------------------------------------------------------ supplier panel
// The message to send a supplier, built only from their open invoices. It is copied, never sent.
function supplierMessage(name: string, period: string, rows: GstItem[]) {
  const line = (i: GstItem) => `- ${i.invoiceNo} dated ${fmtDate(i.invoiceDate)}, GST ${money(taxOf(i.books))}`;
  const notFiled = rows.filter(i => ["booksOnly","rule37A"].includes(i.bucket) && i.docType === "inv" && !isTestEntry(i) && (taxOf(i.books) ?? 0) > 0);
  const parts = [
    notFiled.length ? ["We could not match these records to the statements checked. Could you confirm the reporting period, recipient GSTIN and any amended references?", ...notFiled.map(line)] : [],
  ].filter((p) => p.length);
  if (!parts.length) return "";
  return [`Hello ${name || "team"},`, "", `We are reconciling records for ${periodLabel(period)}.`, "", ...parts.flatMap((p) => [...p, ""]), "Thank you."].join("\n");
}

export function SupplierPanel({ run, gstin, badge, onClose, onStep }: {
  run: GstRun; gstin: string; badge?: { label: string; tone: Tone }; onClose: () => void;
  onStep: { go: (d: -1 | 1) => void; pos: number; total: number };
}) {
  const items = run.items.filter((i) => i.gstin === gstin);
  // Problems grouped by what to do; money at risk comes before credit not yet booked.
  const actions = supplierActions(items,run.run.periods);
  const context = items.filter(i=>i.bucket!=="matched" && !actions.includes(i));
  const stepGroups = Array.from(actions.reduce((m, i) => {
    const st = nextStep(i);
    const cur = m.get(st.label) ?? { step: st, rows: [] as GstItem[], risk: 0, gain: 0 };
    cur.rows.push(i); cur.risk += riskOf(i); cur.gain += unclaimedOf(i);
    return m.set(st.label, cur);
  }, new Map<string, { step: { label: string; tone: Tone }; rows: GstItem[]; risk: number; gain: number }>()).values())
    .sort((a, b) => b.risk - a.risk || b.gain - a.gain || b.rows.length - a.rows.length);
  const problems = stepGroups.flatMap((g) => [...g.rows].sort((a, b) => (riskOf(b) + unclaimedOf(b)) - (riskOf(a) + unclaimedOf(a))));
  const matched = items.filter((i) => i.bucket === "matched");
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [showMatched, setShowMatched] = useState(false);
  const [copied, setCopied] = useState("");
  useEffect(() => { setOpenKey(null); setShowMatched(false); setCopied(""); }, [gstin]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === "INPUT") return;
      if (e.key === "ArrowDown" && onStep.pos < onStep.total) { e.preventDefault(); onStep.go(1); }
      if (e.key === "ArrowUp" && onStep.pos > 1) { e.preventDefault(); onStep.go(-1); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onStep]);
  if (!items.length) return null;

  const name = nameOf(items[0]);
  const risk = problems.reduce((s, i) => s + riskOf(i), 0);
  const gain = problems.reduce((s, i) => s + unclaimedOf(i), 0);
  const lead = stepGroups[0];
  const count = (n: number) => `${n} invoice${n === 1 ? "" : "s"}`;
  const verdict = !lead
    ? { label: "No pending review", tone: "ok" as Tone, why: "No records need review in the selected period." }
    : stepGroups.length === 1
      ? { label: `${lead.step.label} (${count(lead.rows.length)})`, tone: lead.step.tone, why: statusLead(lead.rows[0]) || whyShort(lead.rows[0]) }
      : { label: `${lead.step.label} (${count(lead.rows.length)})`, tone: lead.step.tone,
          why: `Also: ${stepGroups.slice(1).map((g) => `${g.step.label.charAt(0).toLowerCase()}${g.step.label.slice(1)} (${g.rows.length})`).join(", ")}.` };
  const riskPeriods = problems.filter((i) => riskOf(i) >= 1).map((i) => i.period).sort();
  const lastDay = riskPeriods.length ? (() => { const [y, m] = riskPeriods[0].split("-").map(Number); return `30 Nov ${m >= 4 ? y + 1 : y}`; })() : "";

  // How this supplier stands, one line per status.
  const byStatus = Array.from(items.reduce((m, i) => {
    const k = statusOf(i);
    const cur = m.get(k) ?? { label: k, tone: i.bucket === "matched" ? "ok" as Tone : nextStep(i).tone, count: 0, tally: 0, filed: 0, hasBooks:false, hasPortal:false, money: 0 };
    cur.count += 1;
    if (i.books && run.run.periods.includes(i.books.period ?? i.period)) {
      cur.hasBooks=true;
      cur.tally += documentTax(i,"books")/100;
    }
    if (i.g2b && run.run.periods.includes(i.g2b.period ?? i.period)) {
      cur.hasPortal=true;
      cur.filed += documentTax(i,"g2b")/100;
    }
    cur.money += riskOf(i) + unclaimedOf(i);
    return m.set(k, cur);
  }, new Map<string, { label: string; tone: Tone; count: number; tally: number; filed: number; hasBooks:boolean; hasPortal:boolean; money: number }>()).values())
    .sort((a, b) => (a.label === "Matched" ? -1 : b.label === "Matched" ? 1 : b.money - a.money));

  const message = run.run.periods.length === 1 ? supplierMessage(name, run.run.periods[0], problems) : "";
  const copy = (text: string, what: string) => navigator.clipboard?.writeText(text).then(() => { setCopied(what); window.setTimeout(() => setCopied(""), 2000); }, () => setCopied("failed"));

  const row = (item: GstItem) => {
    const open = openKey === item.key;
    const amount = riskOf(item) >= 1 ? riskOf(item) : unclaimedOf(item);
    const step = nextStep(item);
    return (
      <li key={item.key}>
        <button onClick={() => setOpenKey(open ? null : item.key)} aria-expanded={open}
          className="grid w-full grid-cols-[minmax(0,1fr)_auto_16px] items-center gap-3 px-3 py-2.5 text-left hover:bg-[#fbfaf8] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#c9a86a]">
          <span className="min-w-0">
            <span className="text-[13px] text-[#1a1a1a]">{item.invoiceNo}</span>
          {item.books && <div className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-stone-600">
        <span>Booked in Tally · {bookingDate(item.books)}</span>
        {uncertainBase(item.books) && <strong className="text-amber-900">Taxable base unverified</strong>}
      </div>}
      {crossMonth(item) && <span className="ml-2 text-xs text-[#15614f]">Tally {periodLabel(item.books?.period ?? item.g2b!.laterBooking!.period!)} · 2B {periodLabel(item.g2b!.period!)}</span>}
            {isTestEntry(item) && <span className="ml-2"><Pill tone="warn">Test entry</Pill></span>}
            <span className="block text-[12px] text-[#6b6157]">{fmtDate(item.invoiceDate)} · <span className={TONE_TEXT[step.tone]}>{!run.run.periods.includes(item.period) ? "Review month " + periodLabel(item.period) : reviewQueue(item)==="hold" ? "On hold" : isDecided(item) ? "Reviewed" : item.bucket === "matched" ? "Matched" : step.label}</span></span>
          </span>
          <span className={`text-[13px] font-semibold tabular-nums ${riskOf(item) >= 1 ? "text-[#991b1b]" : "text-[#0369a1]"}`}>{amount >= 1 ? rs(amount) : ""}</span>
          <ChevronRight className={`h-3.5 w-3.5 text-[#b5a99a] transition-transform ${open ? "rotate-90" : ""}`} />
        </button>
        {open && (
          <div className="border-t border-[#ece6dc] bg-[#fdfcfa] px-3 py-3">
            {item.bucket !== "matched" && <p className="mb-2 text-[12.5px] text-[#3d3530]">{whyShort(item)}</p>}
            <CompareGrid item={item} />
          </div>
        )}
      </li>
    );
  };

  return (
    <Drawer open onClose={onClose} title={name || "Supplier name not in Tally"}
      subtitle={gstin
        ? <button type="button" title="Copy GSTIN" onClick={() => copy(gstin, "gstin")} className="inline-flex items-center gap-1.5 rounded text-[#6b6157] hover:text-[#1a1a1a] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#c9a86a]">{gstin}{copied === "gstin" ? <Check className="h-3 w-3 text-[#065f46]" /> : <Copy className="h-3 w-3" />}</button>
        : "No GSTIN"}
      badges={badge ? <Pill tone={badge.tone}>{badge.label}</Pill> : undefined}
      footer={<span className="flex items-center gap-2 text-[12px] text-[#6b6157]">
        <button title="Previous supplier (↑)" disabled={onStep.pos <= 1} onClick={() => onStep.go(-1)} className={btn}><ChevronLeft className="h-3.5 w-3.5" />Previous</button>
        <span className="tabular-nums">Supplier {onStep.pos} of {onStep.total}</span>
        <button title="Next supplier (↓)" disabled={onStep.pos >= onStep.total} onClick={() => onStep.go(1)} className={btn}>Next<ChevronRight className="h-3.5 w-3.5" /></button>
      </span>}>
      <section className={`rounded-lg border-l-[3px] bg-[#fbfaf8] px-4 py-3 ${TONE_EDGE_COLOR[verdict.tone]}`}>
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5">
          <h3 className={`text-[15px] font-semibold ${TONE_TEXT[verdict.tone]}`}>{verdict.label}</h3>
          <span className="text-right text-[15px] font-semibold tabular-nums">
            {risk >= 1 && <span className="block text-[#991b1b]">{short(risk)} to check</span>}
            {gain > 0 && <span className={`block text-[#0369a1] ${risk >= 1 ? "text-[12.5px] font-medium" : ""}`}>{short(gain)} portal GST</span>}
          </span>
        </div>
        <div className="mt-1 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 text-[12.5px]">
          <p className="text-[#3d3530]">{verdict.why}</p>
          {lastDay && <span className="text-[#6b6157]">Check deadline for the original document</span>}
        </div>
      </section>

      <h4 className="mb-2 mt-5 text-[13px] font-semibold text-[#1a1a1a]">{run.run.periods.length > 1 ? "All reconciled months" : periodLabel(run.run.periods[0])} · Linked records</h4>
      <div className="overflow-x-auto rounded-[10px] border border-[#ece6dc] text-[12.5px] tabular-nums">
        <div className="grid grid-cols-[minmax(0,1fr)_70px_110px_120px] bg-[#f7f4ef] px-3 py-2 text-[12px] font-semibold text-[#3d3530]">
          <span>Status</span><span className="text-right">Records</span><span className="text-right">GST in Tally</span><span className="text-right">GST in 2B</span>
        </div>
        {byStatus.map((s) => (
          <div key={s.label} className="grid grid-cols-[minmax(0,1fr)_70px_110px_120px] border-t border-[#ece6dc] px-3 py-2">
            <span className={`font-medium ${TONE_TEXT[s.tone]}`}>{s.label}</span>
            <span className="text-right text-[#1a1a1a]">{s.count}</span>
            <span className="text-right text-[#1a1a1a]">{s.hasBooks ? money(s.tally) : "—"}</span>
            <span className="text-right text-[#1a1a1a]">{s.hasPortal ? money(s.filed) : "—"}</span>
          </div>
        ))}
      </div>

      {problems.length > 0 && (
        <>
          <h4 className="mb-2 mt-5 text-[13px] font-semibold text-[#1a1a1a]">Records that need review <span className="font-normal text-[#6b6157]">({problems.length})</span></h4>
          <ul className="divide-y divide-[#ece6dc] rounded-[10px] border border-[#ece6dc]">{problems.map(row)}</ul>
        </>
      )}
      {context.length > 0 && (
        <details className="mt-4">
          <summary className="cursor-pointer text-sm">Other periods, on hold or reviewed ({context.length})</summary>
          <ul className="divide-y divide-stone-200">{context.map(row)}</ul>
        </details>
      )}
      {matched.length > 0 && (
        showMatched
          ? <>
              <h4 className="mb-2 mt-5 text-[13px] font-semibold text-[#1a1a1a]">Matched <span className="font-normal text-[#6b6157]">({matched.length})</span></h4>
              <ul className="divide-y divide-[#ece6dc] rounded-[10px] border border-[#ece6dc]">{matched.map(row)}</ul>
            </>
          : <button onClick={() => setShowMatched(true)} className="mt-3 text-[12.5px] font-medium text-[#3d3530] underline decoration-dotted underline-offset-2">Show {matched.length} matched invoice{matched.length === 1 ? "" : "s"}</button>
      )}

      {message && (
        <>
          <div className="mb-2 mt-5 flex items-baseline justify-between gap-3">
            <h4 className="text-[13px] font-semibold text-[#1a1a1a]">Message to send</h4>
            <button onClick={() => copy(message, "message")} className={btn}>{copied === "message" ? <><Check className="h-3.5 w-3.5" />Copied</> : copied === "failed" ? "Copy failed" : <><Copy className="h-3.5 w-3.5" />Copy</>}</button>
          </div>
          <pre className="max-h-[220px] overflow-auto whitespace-pre-wrap rounded-[10px] border border-[#ece6dc] bg-[#fbfaf8] px-3 py-2.5 font-sans text-[12.5px] leading-relaxed text-[#3d3530]">{message}</pre>
          <p className="mt-1.5 text-[11.5px] text-[#6b6157]">Copy it into WhatsApp or email. Nothing is sent from here.</p>
        </>
      )}
    </Drawer>
  );
}


function crossMonth(i: GstItem) {
  const period = i.books?.period ?? i.g2b?.laterBooking?.period;
  return !!period && !!i.g2b?.period && period !== i.g2b.period;
}

function inFilter(item: GstItem, full: string) {
  const [id, months] = full.split("@");
  if (months && !months.split(",").includes(item.period)) return false;
  if (id === "cross") return !!item.books && crossMonth(item);
  if (id === "all") return true;
  if (id === "needs") return needsReview(item);
  if (["check","rcm","timing","hold","done","matched"].includes(id)) return reviewQueue(item)===id;

  const group = GROUPS.find((g) => g.id === id);
  if (group) return group.buckets.includes(item.bucket) && !isDecided(item);
  return item.bucket === id;
}

export function ReviewView({ run, scope, bucket, onBucket, onChanged, onRun, onPreview, initialQuery = "" }: {
  onPreview?:PreviewDecision;
  run: GstRun | null; scope: GstScopeInput; bucket: string; onBucket: (id: string) => void; onChanged: () => Promise<void>; onRun: () => void; initialQuery?: string;
}) {
  const [query,setQuery] = useState(initialQuery);
  const [supplier,setSupplier] = useState("");
  const [reason,setReason] = useState("");
  const [sort,setSort] = useState("priority");
  const [threshold,setThreshold] = useState("");
  const [custom,setCustom] = useState("");
  const [supplierQuery,setSupplierQuery] = useState("");
  const issues = useMemo(()=>{
    const rows = [...(run?.items ?? []),...(run?.relatedItems ?? [])];
    const hints=possibleReferences(run?.items ?? []);
    return new Map(rows.map(i=>[i,issueTypes(i,hints.get(i) ?? false)]));
  },[run]);
  const [panel,setPanel] = useState<"filters"|"summary"|null>(null);
  if (!run) return <NoRun onRun={onRun}/>;
  const related = run.relatedItems ?? [];
  const tabs = [["needs","Needs review"],["hold","On hold"],["done","Reviewed"],["matched","Matched"],["all","All records"]];
  if (related.length) tabs.push(["related","Other periods"]);
  const main = tabs.some(([id])=>id===bucket) ? bucket : bucket==="cross" ? "all" : "needs";
  const selectedReason = reason || (main!==bucket ? bucket : "");
  const supplierMap = new Map<string,string>();
  for (const i of [...run.items,...related]) if(i.gstin) supplierMap.set(i.gstin,nameOf(i)||supplierMap.get(i.gstin)||i.gstin);
  const suppliers = Array.from(supplierMap).sort((a,b)=>a[1].localeCompare(b[1]));
  const q = query.toLowerCase().trim();
  const includes = (i:GstItem)=> (!supplier || i.gstin===supplier) && (!q ||
    [i.invoiceNo,i.gstin,nameOf(i),i.books?.voucherNumber,i.g2b?.laterBooking?.voucherNumber,i.g2b?.invoiceNo,i.g2a?.invoiceNo,
      i.g2b?.supplierName,i.g2a?.supplierName].some(s=>s?.toLowerCase().includes(q)));
  const minGap=threshold==="custom"?custom:threshold;
  const aboveGap=(i:GstItem)=>!minGap || gstMagnitude(i,"gap",timesBooked(i))>Math.round(Number(minGap)*100);
  const searched = run.items.filter(i=>includes(i) && aboveGap(i));
  const references = related.filter(i=>includes(i) && aboveGap(i));
  const dataset = main==="related" ? references : searched.filter(i=>inFilter(i,main));
  const reasons = Array.from(new Set(dataset.flatMap(i=>issues.get(i)??[]))).sort()
    .map(label=>["status:"+label,label]);
  const special = GROUPS.find(g=>g.id===selectedReason)?.label ??
    ({cross:"Cross-month links",double:"Possible doubled taxable value",check:"To investigate",rcm:"Reverse charge",timing:"Timing"} as Record<string,string>)[selectedReason];
  if (selectedReason && !reasons.some(([id])=>id===selectedReason))
    reasons.unshift([selectedReason,special ?? selectedReason.replace("status:","")]);
  const matches = (i:GstItem,id:string) => !id || (id==="double" ? doubleTaxable(i)
    : id.startsWith("status:") ? issues.get(i)?.includes(id.slice(7)) : inFilter(i,id));
  const rank = (i:GstItem) => ["check","rcm","timing","hold","done","matched"].indexOf(reviewQueue(i));
  const amount = (i:GstItem) => sort==="value" ? invoiceValue(i) : gstMagnitude(i,sort,timesBooked(i));
  const items = dataset.filter(i=>matches(i,selectedReason)).sort((a,b)=>
    (sort==="priority" ? rank(a)-rank(b) : sort==="date" ? (b.invoiceDate||"").localeCompare(a.invoiceDate||"") : 0) ||
    (sort==="supplier" || sort==="date" ? 0 : amount(b)-amount(a)) ||
    nameOf(a).localeCompare(nameOf(b)) || a.invoiceNo.localeCompare(b.invoiceNo,undefined,{numeric:true}));
  const selectReason = (id:string)=>{setReason(id);onBucket(main);};
  const reviewed = searched.filter(i=>reviewQueue(i)==="done").length;
  const total = searched.filter(i=>i.bucket!=="matched").length;
  const doubled = items.filter(doubleTaxable).length;
  const reset = ()=>{setQuery("");setSupplier("");setSupplierQuery("");setThreshold("");setCustom("");setSort("priority");selectReason("");};
  const filters = [minGap && "GST diff. > ₹"+minGap,
    supplier && supplierMap.get(supplier), ({tally:"Highest Tally GST",portal:"Highest portal GST",gap:"Largest GST difference",value:"Highest invoice value",date:"Newest first",supplier:"Supplier A–Z"} as Record<string,string>)[sort]].filter(Boolean);
  const showLinks = main!=="related" && references.length>0 && !!(supplier||q);
  const toggle = (id:"filters"|"summary")=>setPanel(panel===id ? null : id);
  return <div className="space-y-3">
    <div className="grid grid-cols-2 items-center gap-2 sm:flex sm:flex-wrap">
      <select aria-label="Invoice status" className={inputCls+" !h-9 min-w-0 w-full sm:!w-44 !font-semibold"} value={main}
        onChange={e=>{setReason("");onBucket(e.target.value);}}>
        {tabs.map(([id,label])=><option key={id} value={id}>{label} ({id==="related" ? references.length : searched.filter(i=>inFilter(i,id)).length})</option>)}
      </select>
        <select disabled={!reasons.length} aria-label="Issue type" title={reasons.find(([id])=>id===selectedReason)?.[1]} className={inputCls+" !h-9 min-w-0 truncate w-full sm:!w-52 max-sm:!px-1.5"} value={selectedReason}
          onChange={e=>selectReason(e.target.value)}>
          <option value="">All issue types</option>
          {reasons.map(([id,label])=>[id,label,dataset.filter(i=>matches(i,id)).length] as const)
            .filter(([id,,count])=>count || id===selectedReason).map(([id,label,count])=>
              <option key={id} value={id}>{label} ({count})</option>)}
        </select>
      <div className="col-span-2 flex min-w-0 flex-1 items-center gap-2">
      <button className={btn+" !h-9 aria-expanded:bg-stone-200"} aria-label="Summary" title="Summary" aria-expanded={panel==="summary"} onClick={()=>toggle("summary")}>
        <ChartNoAxesColumn size={15}/><span className="hidden lg:inline">Summary</span>
      </button>
      <label className="relative order-first ml-auto flex min-w-0 flex-1 items-center sm:order-none sm:max-w-xs">
        <Search className="pointer-events-none absolute left-3 size-4 text-stone-500"/>
        <input type="search" aria-label="Search invoices" value={query} onChange={e=>setQuery(e.target.value)}
          placeholder="Search invoices or GSTIN" className={inputCls+" !h-9 w-full !pl-9"}/>
      </label>
      <button className={btn+" !h-9 aria-expanded:bg-stone-200"} aria-label="Filters and sorting" aria-expanded={panel==="filters"} onClick={()=>toggle("filters")}>
        <SlidersHorizontal size={14}/><span className="hidden sm:inline">Filters</span>{filters.length || null}
      </button>
    </div>
    </div>
    {panel==="summary" && <div className="rounded-xl border border-stone-200 bg-white px-4 py-3 text-xs text-stone-600">
      <div className="flex flex-wrap items-center gap-2">
        <strong className="text-stone-800">{reviewed} of {total} reviewed</strong>
        {total>0 && <progress aria-label="Review progress" className="h-1.5 w-24 accent-emerald-700" value={reviewed} max={total}/>}
        <span className="ml-auto">Gross GST by source · Notes shown at absolute value</span>
      </div>
      <div className="mt-3 grid grid-cols-[1fr_auto_auto] gap-x-3 gap-y-2 border-t border-stone-100 pt-3 text-right tabular-nums max-sm:text-[11px]">
        <span className="text-left">Outstanding</span><span>Tally</span><span>Portal</span>
        {[["check","To investigate"],["rcm","Reverse charge"],["timing","Different months"],["hold","On hold"]].map(([id,title])=>{
          const rows = searched.filter(i=>reviewQueue(i)===id);
          const gross = (source:"tally"|"portal") => rows.reduce((sum,i)=>sum+Math.max(0,gstMagnitude(i,source,timesBooked(i))),0)/100;
          return rows.length>0 && <button key={id} className="col-span-3 grid grid-cols-subgrid items-center text-right hover:text-emerald-800"
            onClick={()=>{setReason(id==="hold"?"":id);onBucket(id==="hold"?"hold":"needs");setPanel(null);}}>
            <span className="text-left font-medium text-emerald-800">{title} ({rows.length})</span>
            <span>{money(gross("tally"))}</span><span>{money(gross("portal"))}</span>
          </button>;
        })}
      </div>
      <p className="mt-3">GST difference = Tally − portal. Portal amounts use GSTR-2B unless marked 2A.</p>
      {references.length>0 && <button className="mt-2 font-medium text-emerald-800 underline" onClick={()=>{setReason("");onBucket("related");setPanel(null);}}>Linked to other periods ({references.length})</button>}
    </div>}
    {panel==="filters" && <div className="grid gap-2 sm:grid-cols-3">
        <div className="flex flex-col gap-2">
          <input type="search" className={inputCls} placeholder="Find supplier or GSTIN" aria-label="Find supplier or GSTIN"
            value={supplierQuery} onChange={e=>{setSupplierQuery(e.target.value);setSupplier("");}}/>
        <select aria-label="Supplier" title={supplierMap.get(supplier)} className={inputCls+" min-w-0 truncate w-full"} value={supplier} onChange={e=>{setSupplier(e.target.value);setSupplierQuery("");}}>
          <option value="">All suppliers</option>
          {suppliers.filter(([id,name])=>supplier===id || (name+" "+id).toLowerCase().includes(supplierQuery.trim().toLowerCase())).map(([gstin,name])=><option key={gstin} value={gstin}>{name}{name===gstin?"":" · "+gstin}</option>)}
        </select>
        </div>
        <div className="flex flex-col gap-2">
          <select aria-label="Absolute GST difference" value={threshold} onChange={e=>setThreshold(e.target.value)} className={inputCls+" min-w-0 w-full"}>
            <option value="">Any GST difference</option>
            {["1","100","1000"].map(n=><option value={n} key={n}>GST difference above ₹{Number(n).toLocaleString("en-IN")}</option>)}
            <option value="custom">Custom difference</option>
          </select>
          {threshold==="custom" && <input className={inputCls+" w-full"} aria-label="GST difference above rupees" type="number" min="0" step="0.01" placeholder="Above ₹" value={custom} onChange={e=>setCustom(e.target.valueAsNumber>=0?e.target.value:"")}/>}
          {threshold && <span className="text-xs text-stone-600">Absolute difference · Requires both amounts</span>}
        </div>
        <select aria-label="Sort invoices" className={inputCls+" min-w-0 w-full"} value={sort} onChange={e=>setSort(e.target.value)}>
          <option value="priority">Priority</option>
          <option value="tally">Highest Tally GST</option>
          <option value="portal">Highest portal GST</option>
          <option value="gap">Largest GST difference</option>
          <option value="value">Highest value (taxable + GST)</option>
          <option value="date">Newest invoice first</option>
          <option value="supplier">Supplier A–Z</option>
        </select>
    </div>}
    {(query||selectedReason||filters.length>0) && <div className="flex flex-wrap items-center gap-2 text-xs text-stone-600">
      <span aria-live="polite">{showLinks && !items.length ? "No matches in this list" : items.length+(items.length===1?" result":" results")}</span>
      {panel!=="filters" && filters.map((label,index)=><span key={index} className="max-w-full truncate rounded bg-stone-200/70 px-2 py-1">{label}</span>)}
      <button onClick={reset} className="font-medium text-emerald-800 underline">Clear</button>
    </div>}
    {doubled>0 && items.length>1 && <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-950">
      <span>In <b>{doubled} {doubled===1?"record":"records"}</b>, the Tally taxable value is about twice the GSTR-2B value. Check the import first.</span>
      {selectedReason!=="double" && <button className="font-medium underline underline-offset-2" onClick={()=>selectReason("double")}>Show only these</button>}
    </div>}
    {showLinks && <button className="block text-xs font-medium text-emerald-800 underline" onClick={()=>{setReason("");onBucket("related");}}>
      View {references.length} linked to another period
    </button>}
    {main==="related" && <p className="text-xs text-stone-600">Reported this month. These records belong to another month’s review list.</p>}
    {(items.length>0 || !showLinks) && <ItemTable key={JSON.stringify([bucket,reason,supplier,query,sort,minGap])} items={items} run={run} scope={scope} onPreview={onPreview} onChanged={onChanged}/>}
  </div>;
}
