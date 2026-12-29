"use client";

import { SupplierEvidence } from "./SupplierEvidence";
import { CalculationDetails } from "./CalculationDetails";
import { sourceFigures, supplierTax, documentTax, monthlyItems } from "./gst-figures";
import "./invoices.css";
import "./review-summary.css";
import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUpDown, CalendarDays, ChevronDown, ArrowRight, Check, ChevronLeft, ChevronRight, ClipboardCheck, Copy, Info, Scale, Search, SlidersHorizontal, ChartNoAxesColumn } from "lucide-react";
import {
  ago, DECISION_LABEL, fmtDate, gstCall, inr, inrShort, periodLabel,
  type GstItem, type GstRun, type GstScopeInput, type GstSide,
} from "@/lib/gst-client";
import { summaryDetail, comparisonSides, legacyDuplicate, extra2A, issueMenu, recordCounts, reviewCategories, invoiceComparison, referenceDiff, timingOnly, reviewPairs, exceedsTolerance, rateSource, supplierActions, needsReview, portalRates, issueTypes, invoiceValue, possibleReferences, reviewQueue, gstMagnitude, uncertainBase, relatedReports } from "./invoice-review";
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
  { id: "g:timing", label: "Different reporting month", hint: "Tally and GSTR-2B show different months", buckets: ["periodShift"], tone: "stone", dot: "#b8ac9a" },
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
const timesBooked = (item: GstItem) => (item.bucket === "duplicate" ? item.books?.duplicateBookings?.length ?? Math.max(2, dupVouchers(item).length) : 1);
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
    if (item.g2b.rcm) return "GSTR-2B marks this invoice as reverse charge. Payment and ITC are unverified.";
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
    ...run, items, bookItems:run.items, portalItems, relatedItems: relatedReports(run.items,items,on),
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
  const inTally = figures.books.incomplete ? undefined : figures.books.total/100;
  const in2B = figures.portal.total/100;
  const in3B = figures.return3B?.net!=null ? figures.return3B.net/100 : undefined;
  const linked = items.filter(i => i.books && i.g2b);
  const counts=recordCounts(items);
  const books = items.filter(i => i.books);
  const cross = linked.filter(crossMonth).length;
  const open = items.filter(needsReview);
  const tests = items.filter(isTestEntry).length;
  const unlinked=open.filter(i=>groupOf(i.bucket)?.id==="g:chase");
  const coverage=books.length ? 100*linked.length/books.length : 0;
  return (
    <div className="space-y-4 pb-10 text-[#242922] tabular-nums">
      <section aria-label="Reconciliation status" className={card+" overflow-hidden"}>
        <div className="grid grid-cols-3 divide-x divide-stone-200">
          {([["all","Total records","text-stone-900"],["matched","Matched","text-emerald-800"],["needs","Needs review",counts.needs?"text-amber-800":"text-stone-900"]] as const).map(([id,label,color])=>
            <button type="button" key={id} onClick={()=>onOpen(id)} className="group min-w-0 px-2 py-4 text-left hover:bg-stone-50 sm:px-6 sm:py-5">
              <span className="flex items-center justify-between gap-1 text-[11px] font-medium text-stone-600 sm:text-[13px]">{label}<ChevronRight className="hidden size-4 text-stone-400 group-hover:text-stone-800 sm:block"/></span>
              <strong className={"mt-1 block text-2xl font-semibold tracking-tight sm:text-[32px] "+color}>{counts[id]}</strong>
            </button>)}
        </div>
        {(counts.hold>0 || counts.done>0) && <div className="flex gap-5 border-t border-stone-100 px-4 py-2 sm:px-6">
          {counts.hold>0 && <button className={overviewLink} onClick={()=>onOpen("hold")}>On hold · {counts.hold}<ChevronRight size={14}/></button>}
          {counts.done>0 && <button className={overviewLink} onClick={()=>onOpen("done")}>Reviewed · {counts.done}<ChevronRight size={14}/></button>}
        </div>}
      </section>
      <section className={card+" overflow-hidden"}>
        <div className="grid md:grid-cols-2">
          <div className="min-w-0 p-4 sm:p-6">
            <h2 className="mb-2 text-[15px] font-semibold">What needs attention</h2>
            {counts.needs ? <div className="divide-y divide-stone-100">
              {reviewCategories.map(([id,title])=>counts[id]>0 &&
                <button type="button" key={id} onClick={()=>onOpen(id)} className="group flex w-full items-center gap-2 py-3 text-left text-[13px] hover:text-emerald-800">
                  <span className="mr-auto">{title}</span>
                  <strong className="text-[15px] font-semibold">{counts[id]}</strong>
                  <ChevronRight className="size-4 text-stone-400 group-hover:text-emerald-800"/>
                </button>)}
            </div> : <p className="mt-4 text-sm text-stone-600">{counts.hold?"Only held records remain.":"No records need review."}</p>}
          </div>
          <div className="min-w-0 border-t border-stone-200 bg-[#fafaf7] p-5 sm:p-6 md:border-l md:border-t-0">
            <h2 className="mb-3 text-[15px] font-semibold">GST amounts by source</h2>
            <dl className="space-y-2.5 text-[13px] text-stone-600">
              {([["Tally · GST after debit notes", inTally], ["GSTR-2B · GST excluding reverse charge", in2B], ["GSTR-3B · net ITC", in3B]] as const).map(([label,n]) =>
                <div key={label} className="flex items-baseline justify-between gap-3 last:border-t last:border-stone-200 last:pt-2.5">
                  <dt>{label}</dt><dd className="whitespace-nowrap text-[16px] font-semibold text-stone-900" title={money(n)}>{n === undefined ? (label.startsWith("GSTR-3B")?"Check 3B":"Incomplete") : short(n)}</dd>
                </div>)}
            </dl>
            <p className="mt-3 text-xs leading-relaxed text-stone-600">These totals cover different records. A difference alone doesn’t show missed or excess credit.</p>
          </div>
        </div>
        <CalculationDetails key={run.run.periods.join()} figures={figures} run={run} wholeRun={wholeRun}
          onCross={()=>onOpen("cross")}/>
      </section>
      <section className={card+" p-4 sm:px-6"}>
        <div className="flex flex-wrap items-center justify-between gap-2 text-[13px]">
          <h2 className="font-medium">Tally records linked to GSTR-2B</h2>
          <strong className="text-base font-semibold">{books.length?coverage.toFixed(1)+"%":"—"}</strong>
        </div>
        {books.length>0 && <div className="my-2 h-1.5 overflow-hidden rounded-full bg-stone-100" aria-hidden>
          <div className="h-full rounded-full bg-emerald-700" style={{width:coverage+"%"}}/>
        </div>}
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-stone-600">
          <span>{books.length ? linked.length+" of "+books.length+" linked · "+(books.length-linked.length)+" unlinked" : "No Tally records this month"}</span>
          {cross>0 && <button className={overviewLink} onClick={()=>onOpen("cross")}>{cross} linked to another GSTR-2B month <ArrowRight className="size-4"/></button>}
        </div>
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



// ------------------------------------------------------------------- compare
const money = (n: number | undefined) => (n === undefined ? "—" : `₹${Number(n).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const sameDate = (a?: string, b?: string) => !a || !b || fmtDate(a) === fmtDate(b);
type Side = NonNullable<GstSide>;
const ROWS: { label: string; get: (s: Side) => number; total?: boolean; optional?: boolean }[] = [
  { label: "Taxable value", get: (s) => s.tax.taxable },
  { label: "CGST", get: (s) => s.tax.cgst, optional: true },
  { label: "SGST", get: (s) => s.tax.sgst, optional: true },
  { label: "IGST", get: (s) => s.tax.igst, optional: true },
  { label: "Cess", get: (s) => s.tax.cess, optional: true },
  { label: "Total GST", get: (s) => s.tax.cgst + s.tax.sgst + s.tax.igst + s.tax.cess, total: true },
];

// Keep supporting evidence separate from the amounts already shown above.
function ReviewEvidence({ item: original, explanation }: { item: GstItem; explanation?: string }) {
  const item = original.g2b?.laterBooking ? {...original,books:original.g2b.laterBooking} : original;
  const portal = item.g2b ?? item.g2a;
  const base = item.books?.raw?.baseReview;
  const rate = rateSource(item);
  const rates = portalRates(rate.side);
  const portalName = item.g2b ? "GSTR-2B" : "GSTR-2A";
  const times = timesBooked(item);
  const book=item.books;
  const differences=book && portal && !legacyDuplicate(item) ? ROWS.flatMap(r=>{
    if(r.label==="Taxable value" && uncertainBase(book)) return [];
    const gap=delta(r.get(book),r.get(portal));
    return gap ? [r.label+" "+deltaText(gap)] : [];
  }) : [];
  const otherRefs=([["Tally",book],[portalName,portal]] as const).flatMap(([name,side])=>
    side && (side.invoiceNo!==item.invoiceNo || !sameDate(side.invoiceDate,item.invoiceDate))
      ? [name+" · "+side.invoiceNo+" · "+fmtDate(side.invoiceDate)] : []);
  if(!book && !otherRefs.length && !explanation) return null;
  return (
    <details className="review-evidence">
      <summary><ChevronRight size={15}/>Supporting details</summary>
      {explanation && <p>{explanation}</p>}
      {otherRefs.map(ref=><p key={ref}>{ref}</p>)}
      {book && times>1 && <p>{times} bookings · {andList(dupVouchers(item))}</p>}
      {book && times===1 && book.voucherNumber && book.voucherNumber!==book.invoiceNo && <p>Voucher {book.voucherNumber}</p>}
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
      {differences.length>0 && <p>Tally − {portalName} · {differences.join(" · ")}</p>}
    </details>
  );
}

function ReviewSummary({item,candidate}:{item:GstItem;candidate?:GstItem}) {
  const [copy,setCopy]=useState<"idle"|"done"|"failed">("idle");
  const a=item.books ?? item.g2b?.laterBooking ?? null, b=item.g2b;
  const rcm=!!(a?.rcm || b?.rcm || (!b && item.g2a?.rcm) || item.flags.includes("rcm"));
  const count=timesBooked(item);
  const twoA=extra2A(item.g2a,b) ? item.g2a : null;
  const unknown=uncertainBase(a) || legacyDuplicate(item);
  const base=a && !unknown ? a.tax.taxable : undefined;
  const tax=a && !legacyDuplicate(item) ? taxOf(a)! : undefined;
  const baseGap=base!==undefined && b ? delta(base,b.tax.taxable) : 0;
  const taxGap=tax!==undefined && b ? delta(tax,taxOf(b)!) : 0;
  const baseAlert=base!==undefined && b && exceedsTolerance(item,base,b.tax.taxable);
  const taxAlert=a && b && (["cgst","sgst","igst","cess"] as const).some(k=>exceedsTolerance(item,a.tax[k],b.tax[k]));
  const swap=item.bucket==="valueDiff" && !!candidate;
  const other=swap ? candidate.g2b : candidate?.books ?? candidate?.g2b;
  const matched=item.bucket==="matched";
  const direction=(gap:number)=>money(Math.abs(gap)/100)+(gap>0?" higher":" lower");
  const documentName=({crn:a?"Tally debit note":"Credit note",dbn:"Supplier debit note",imp:"Bill of entry",isd:"ISD credit"} as Record<string,string>)[item.docType] || "Invoice";
  const status=statusOf(item);
  let title=nextStep(item).label, hint=whyShort(item);
  if(matched) {
    title=unknown ? "Check the taxable value" : baseGap || taxGap ? "Amounts within tolerance" : "Invoice amounts agree";
    hint=unknown ? "Confirm the taxable charges on the original bill." : "The match covers the invoice details only.";
  } else if(other) {
    title=swap?"Possible invoice number swap":candidate?.gstin!==item.gstin?"Check both GSTINs":"Check a possible match";
    hint=swap ? "Compare both originals with GSTR-2B "+other.invoiceNo+" before changing either reference."
      : "Compare with "+(candidate?.books?"Tally ":"GSTR-2B ")+other.invoiceNo+" ("+money(taxOf(other))+" GST)"+(candidate?.gstin!==item.gstin?" · GSTIN "+candidate?.gstin:"")+". The records are still separate.";
  } else if(item.g2b?.skippedBooking || item.books?.relatedNotes?.length || item.gstin?.length===14) {
    // Keep the specific voucher or registration warning above the fold.
  } else if(rcm && b && item.bucket==="portalOnly") {
    title=a ? "Check reverse charge records" : "Find this invoice in Tally";
    hint=a ? "Check the linked voucher against the GST payment and ITC records."
      : "Search other months and the supplier ledger. Then check the reverse charge payment and ITC records.";
  } else if(item.bucket==="portalOnly" && b && item.docType==="inv") {
    title="Check for an existing booking";
    hint="Search Tally across months before booking this invoice.";
  } else if(item.bucket==="booksOnly" && item.docType==="inv" && tax) {
    title="Check the reporting month";
    hint="Verify the GSTIN and invoice number before contacting the supplier.";
  } else if(item.bucket==="valueDiff" && !unknown && item.matchType!=="fuzzy") {
    if(baseAlert) {
      title="Tally’s taxable value is "+direction(baseGap);
      hint=taxAlert?"Check the taxable value and GST on the original bill.":"Check the taxable value on the original bill.";
    } else if(taxAlert) {
      title=taxGap?"Tally GST is "+direction(taxGap):"GST components differ";
      hint="Compare the tax breakdown with the original invoice.";
    } else if(isDateOnly(item)) {
      title="Check the invoice date";
      hint="Tally · "+fmtDate(a?.invoiceDate)+"   /   GSTR-2B · "+fmtDate(b?.invoiceDate);
    }
  } else if(item.bucket==="duplicate") {
    title=count+" possible bookings";
  } else if(item.bucket==="portalOnly" && item.docType==="dbn") {
    title="Check the original adjustment";
    hint="Look for a corresponding credit note in Tally, including other months.";
  }
  if(item.bucket==="valueDiff" && unknown && !other) hint="Check which charges on the original invoice were taxable.";
  const copyNumber=async()=>{
    try {await navigator.clipboard.writeText(item.invoiceNo);setCopy("done");}
    catch {setCopy("failed");}
  };
  return <section className="review-summary">
    <div className={"review-status"+(matched?" is-match":"")}>
      {matched?<Check size={16}/>:<Search size={15}/>}{status}{item.flags.includes("amended")?" · Amended":""}
    </div>
    <h3>{title}</h3>
    <p>{hint}</p>
    <div className="review-document">
      <div className="review-ref">
        <div><span>{documentName} · {fmtDate(item.invoiceDate)}</span><strong>{item.invoiceNo||"No reference"}</strong></div>
        {item.invoiceNo && <button type="button" className={btn} onClick={copyNumber}>
          {copy==="done"?<><Check size={14}/>Copied</>:<><Copy size={14}/>Copy number</>}
        </button>}
      </div>
      {copy==="failed" && <p role="alert" className="p-2 text-xs">Select the number above to copy it manually.</p>}
      <table aria-label="Invoice amounts">
        <thead><tr><th>Amount</th><th>Tally{count>1?" ("+count+")":""}</th>{twoA && <th>GSTR-2A</th>}<th>GSTR-2B</th></tr></thead>
        <tbody>
          <AmountRows a={a} b={b} twoA={twoA} unverified={legacyDuplicate(item)} rcm={rcm}/>
        </tbody>
      </table>
      {legacyDuplicate(item) && <p className="review-extra">Recalculate to verify amounts for all bookings.</p>}
    </div>
    <ReviewEvidence item={item} explanation={hint!==whyShort(item) && !(rcm && b && !a && !b.skippedBooking && item.bucket==="portalOnly") ? whyShort(item) : undefined}/>
  </section>;
}

function AmountRows({a,b,twoA,showRefs=true,unverified=false,rcm=!!(a?.rcm || b?.rcm)}:{a:GstSide;b:GstSide;twoA?:GstSide;showRefs?:boolean;unverified?:boolean;rcm?:boolean}) {
  const rows = ROWS.filter(r=>!r.optional || (a && !unverified && r.get(a)) || (b && r.get(b)) || (twoA && r.get(twoA)));
  if(!rcm) rows.push({label:"Taxable value + GST",get:s=>s.tax.taxable+taxOf(s)!,total:true});
  return <>{twoA && showRefs && <tr className="amount-row"><th scope="row">Document</th>
    {[a,twoA,b].map((side,n)=><td key={n}>{side ? <>{side.invoiceNo}<br/>{fmtDate(side.invoiceDate)}
      {side.period && <span className="block text-xs text-stone-500">{periodLabel(side.period)}</span>}
      {side.rcm && <span className="block">RCM</span>}</> : "—"}</td>)}
  </tr>}{rows.map((r,index)=>{
    const unknown = (index===0 || (!rcm && index===rows.length-1)) && uncertainBase(a);
    const left = a && !unknown && !unverified ? r.get(a) : undefined;
    const right = b ? r.get(b) : undefined;
    const amounts=[left,right,twoA ? r.get(twoA) : undefined].filter((n):n is number=>n!==undefined);
    const differs = !r.total && amounts.some(n=>delta(n,amounts[0])!==0);
    const cell = (side:GstSide,value?:number) => side
      ? <td>{value===undefined?"Unverified":money(value)}</td>
      : index===0 ? <td rowSpan={rows.length} className="review-empty">No link</td> : null;
    return <tr key={r.label} className={"amount-row"+(r.total?" amount-total":"")+(differs?" review-gap":"")}>
      <th scope="row">{rcm && r.total ? "Reverse charge GST" : r.label}</th>{cell(a,left)}{twoA && cell(twoA,r.get(twoA))}{cell(b,right)}
    </tr>;
  })}</>;
}

function InvoiceComparison({a,b,confirmed,provisional}:{a:Side;b:Side;confirmed:boolean;provisional?:GstSide}) {
  const twoA=extra2A(provisional??null,b)?provisional:null;
  const diff=referenceDiff(a.invoiceNo,b.invoiceNo);
  const gap=delta(taxOf(a)!,taxOf(b)!);
  const same=ROWS.every(r=>delta(r.get(a),r.get(b))===0);
  return <>
    <h3 className="text-base font-semibold">{confirmed?"Match confirmed":diff.title}</h3>
    <p className="mt-1 text-[13px] text-stone-600">{confirmed?"Original invoice numbers are unchanged.":"Check the number on the original invoice before confirming."}</p>
    <div className="my-4 overflow-hidden rounded-xl border border-stone-200">
      <table className="w-full table-fixed text-right text-[11px] tabular-nums sm:text-[13px]">
        <thead className="bg-[#f8f6f2] text-stone-600"><tr>
          <th className="w-[24%] p-2 text-left font-medium sm:px-4">Invoice</th>
          <th className="px-2 sm:px-4">Tally</th>{twoA && <th className="px-2 sm:px-4">GSTR-2A</th>}<th className="px-2 sm:px-4">GSTR-2B</th>
        </tr></thead>
        <tbody>
          <tr className="border-t border-stone-100">
            <th className="p-2 text-left font-medium sm:px-4">Number</th>
            {[diff.left,...(twoA?[[twoA.invoiceNo]]:[]),diff.right].map((parts,n)=><td key={n} className="px-1.5 py-3 font-mono text-xs font-semibold [overflow-wrap:anywhere] sm:px-4 sm:text-[15px]">
              {parts.map((part,j)=>j%2 && part ? <mark key={j} className="rounded-sm bg-amber-200 text-amber-950">{part}</mark>:part)}
            </td>)}
          </tr>
          <tr className="border-t border-stone-100"><th className="p-2 text-left font-normal text-stone-600 sm:px-4">Date</th>
            {[a,...(twoA?[twoA]:[]),b].map((v,n)=><td key={n} className="px-1.5 sm:px-4">{fmtDate(v.invoiceDate)}</td>)}
          </tr>
          <AmountRows a={a} b={b} twoA={twoA} showRefs={false}/>
        </tbody>
      </table>
    </div>
    {!same && <p className="text-xs text-stone-600">{gap ? "GST differs by "+money(Math.abs(gap)/100)+" · Within tolerance" : "Differences within tolerance"}</p>}
    <details className="mt-4 border-t border-stone-200 pt-3 text-xs text-stone-600">
      <summary className="cursor-pointer font-medium text-stone-800">Tally booking details</summary>
      <p className="mt-2 [overflow-wrap:anywhere]">Booked {bookingDate(a)}{a.voucherNumber && " · Voucher "+a.voucherNumber}</p>
      {a.baseEvidence && a.raw?.baseReview && <p className="mt-1">Taxable value · {[a.raw.baseReview.purchaseBase,...a.raw.baseReview.costs].filter(Boolean).map(v=>money(v)).join(" + ")}</p>}
      {a.raw?.partyAmount!=null && <p className="mt-1">Party amount {money(a.raw.partyAmount)}</p>}
    </details>
  </>;
}

function TimingComparison({item}:{item:GstItem}) {
  const portal=item.g2b!, book=item.books ?? portal.laterBooking!;
  const gap=delta(taxOf(book)!,taxOf(portal)!);
  const differs=ROWS.some(r=>delta(r.get(book),r.get(portal))!==0);
  return <>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="flex items-center gap-1.5 text-sm font-semibold text-emerald-800">
        <Check className="size-4" aria-hidden/>Matched across months
      </h3>
      <span className="text-xs text-stone-600 [overflow-wrap:anywhere]">{book.invoiceNo} · {fmtDate(book.invoiceDate)}</span>
    </div>
    <div className="mt-4 overflow-hidden rounded-xl border border-stone-200">
      <table className="w-full table-fixed text-right text-[11px] tabular-nums sm:text-[13px]">
        <thead className="bg-[#f8f6f2]"><tr>
          <th className="w-[24%] p-2 text-left font-medium text-stone-600 sm:px-4">Period</th>
          {[[book.period!,"Tally"],[portal.period!,"GSTR-2B"]].map(([period,label])=>
            <th key={label} className="px-2 py-3 sm:px-4">
              <span className="block font-medium text-stone-600">{label}</span>
              <span className="block text-sm font-semibold sm:text-base">{periodLabel(period)}</span>
            </th>)}
        </tr></thead>
        <tbody><AmountRows a={book} b={portal}/></tbody>
      </table>
      <p className="border-t border-stone-100 px-3 py-2 text-right text-xs text-stone-600 sm:px-4">
        {gap ? <>Tally GST is {money(Math.abs(gap)/100)} {gap>0?"higher":"lower"} · Within tolerance</> : differs ? "Differences within tolerance" : "Amounts match"}
      </p>
    </div>
    <div className="mt-5 flex gap-2.5 text-[13px]">
      <CalendarDays className="mt-0.5 size-4 shrink-0 text-stone-600" aria-hidden/>
      <div><h4 className="font-semibold">Check the ITC claim period</h4>
      <p className="mt-1 text-stone-600">Verify eligibility and whether you already claimed this credit.</p></div>
    </div>
    <details className="mt-4 border-t border-stone-200 pt-3 text-xs text-stone-600">
      <summary className="cursor-pointer font-medium text-stone-800">Tally booking details</summary>
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
        <span>Booked {bookingDate(book)}</span>
        {book.voucherNumber && <span>Voucher {book.voucherNumber}</span>}
        {book.raw?.partyAmount!=null && <span>Party amount {money(book.raw.partyAmount)}</span>}
      </div>
    </details>
  </>;
}

function NoteComparison({book,portal,confirmed}:{book:GstItem;portal:GstItem;confirmed:boolean}) {
  const a=book.books!, b=portal.g2b!;
  const provisional=portal.g2a ?? book.g2a;
  const twoA=extra2A(provisional,b)?provisional:null;
  const quality=/\binferior quality\b/i.test(a.raw?.narration ?? "");
  const rows: [string,string,string][]=[
    ["Note",a.voucherNumber!,b.invoiceNo],
    ["Date",bookingDate(a),fmtDate(b.invoiceDate)],
  ];
  return <>
    <div className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-950">
      <h3 className="font-semibold">{confirmed?"Match confirmed":"Same supplier, taxable value and GST"}</h3>
      <p className="mt-1 text-xs">{confirmed?"Both notes were reviewed together.":quality?"Tally records a deduction for inferior quality. Check that the supplier’s credit note covers the same bills.":"Check that the supplier credited the same adjustment before confirming."}</p>
    </div>
    <div className="mt-3 overflow-hidden rounded-lg border border-stone-200">
      <table className="w-full table-fixed text-right text-xs tabular-nums sm:text-[13px]">
        <thead className="bg-stone-50 text-stone-600"><tr>
          <th className="w-[25%] p-2 text-left">Details</th>
          <th className="p-2 sm:px-4">Tally<span className="block font-normal">Debit note</span></th>
          {twoA && <th className="p-2 sm:px-4">GSTR-2A</th>}
          <th className="p-2 sm:px-4">GSTR-2B<span className="block font-normal">Credit note</span></th>
        </tr></thead>
        <tbody>{rows.map(([label,x,y])=><tr key={label} className="border-t border-stone-100 last:font-semibold">
          <th className="p-2 text-left font-normal">{label}</th>
          <td className="p-2 sm:px-4 [overflow-wrap:anywhere]">{x}</td>{twoA && <td className="p-2 sm:px-4 [overflow-wrap:anywhere]">{label==="Note"?twoA.invoiceNo:fmtDate(twoA.invoiceDate)}</td>}<td className="p-2 sm:px-4 [overflow-wrap:anywhere]">{y}</td>
        </tr>)}<AmountRows a={a} b={b} twoA={twoA} showRefs={false}/></tbody>
      </table>
    </div>
    <div className="my-3 space-y-1 text-[13px] text-stone-700">
      <p><strong>Tally bill reference</strong> · {a.invoiceNo} · {fmtDate(a.invoiceDate)}</p>
      {typeof a.raw?.narration==="string" && a.raw.narration.trim() &&
        <blockquote className="border-l-2 border-stone-300 pl-3 leading-relaxed [overflow-wrap:anywhere]"><strong>Tally narration</strong> · {a.raw.narration}</blockquote>}
    </div>
  </>;
}

function ItemDrawer({ back, backLabel, readOnly, item, candidate, partner, run, scope, onClose, onSaved, onStep, onPreview }: { back?:()=>void; backLabel?:string; readOnly?:boolean; partner?:GstItem; onPreview?:PreviewDecision; candidate?:GstItem; item: GstItem | null; run: GstRun; scope: GstScopeInput; onClose: () => void; onSaved: () => Promise<void>; onStep?: { go: (d: -1 | 1) => void; pos: number; total: number } }) {
  const [separate,setSeparate]=useState(false);
  const paired=!!partner && !separate;
  const linked=!!item?.decision?.pairedWith;
  const confirmed=linked && item?.decision?.decision==="accept";
  const [editingNote,setEditingNote]=useState(false);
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
    const partnerKey=paired?partner?.key:item.pairKey===item.key && (decision==="accept" || decision==="hold" || linked)?item.key:undefined;
    if (onPreview) { onPreview(item.key,decision,note,partnerKey); onClose(); return; }
    setSaving(decision); setError("");
    try {
      await gstCall("POST", "/api/gst/decisions", scope, { itemKey: item.key, runId: run.run.id, decision, note, ...(partnerKey ? {partnerKey} : {}) });
      try { await onSaved(); }
      catch { setError("Review saved. Reload the page to see the updated list."); }
    } catch (e) { setError(e instanceof Error ? e.message : "Could not save the decision."); } finally { setSaving(""); }
  }

  if (!item) return null;

  const comparison=invoiceComparison(item,paired?partner:undefined);
  const timing=timingOnly(item);
  const portalRow = paired && partner?.g2b ? partner : item;
  const corroborated = !!portalRow.g2a && !!portalRow.g2b && !extra2A(portalRow.g2a,portalRow.g2b);
  const canReview = !readOnly && item.bucket!=="matched" && run.run.periods.includes(item.period) && (scope.connectionId!=="local-snapshot" || !!onPreview);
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
            {editingNote && <input autoFocus aria-label="Review note" value={note} onChange={e=>setNote(e.target.value)} maxLength={920} placeholder="Optional review note" className={inputCls+" w-full"}/>}
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs text-stone-600">{onPreview ? "Preview only · Changes reset on reload." : scope.connectionId==="demo" ? "Demo only · Changes reset on reload." : "Saved for your team. Tally and GST returns stay unchanged."}</p>
              {canReview && !editingNote && !isDecided(item) && <button className="shrink-0 text-xs font-medium text-stone-700 hover:underline" onClick={()=>setEditingNote(true)}>{note?"Edit note":"+ Add note"}</button>}
            </div>
          </div>}
          <div className="flex flex-wrap items-center justify-between gap-2">

            {onStep && onStep.total>1 && <span className="flex items-center gap-2 text-[12px] text-[#6b6157]">
              <button title="Previous (↑)" disabled={!!saving || onStep.pos <= 1} onClick={() => onStep.go(-1)} className={btn}><ChevronLeft className="h-3.5 w-3.5" />Previous</button>
              <span className="tabular-nums">{onStep.pos} of {onStep.total}</span>
              <button title="Next (↓)" disabled={!!saving || onStep.pos >= onStep.total} onClick={() => onStep.go(1)} className={btn}>Next<ChevronRight className="h-3.5 w-3.5" /></button>
            </span>}
            <span className="ml-auto flex flex-wrap items-center justify-end gap-2">
              {canReview && <>
                {item.decision && item.decision.decision!=="reopen" && <button disabled={!!saving} onClick={()=>decide("reopen")} className={btn}>{linked && partner?"Reopen both":"Reopen"}</button>}
                {!isDecided(item) && <>
                  {partner && !linked && <button className={btn} disabled={!!saving} onClick={()=>setSeparate(!separate)}>{paired?"Review separately":item.docType==="inv"?"Compare invoices":"Compare notes"}</button>}
                  {(!paired || comparison) && <button disabled={!!saving} onClick={()=>decide("hold")} className={btn}>{item.decision?.decision==="hold"?"Update hold":"Hold"}</button>}
                  <button disabled={!!saving} onClick={()=>decide("accept")} className={btnPrimary}>{paired || (comparison && item.pairKey===item.key)?"Confirm match":"Mark reviewed"}</button>
                </>}
              </>}
            </span>
          </div>
        </div>
      )}>
      {back && <button type="button" className="mb-4 inline-flex items-center gap-1 text-xs font-medium text-stone-600 hover:text-stone-950" onClick={back}><ChevronLeft size={14}/>{backLabel ?? "Back to supplier"}</button>}
      {readOnly && item.bucket!=="matched" && <p className="mb-3 text-xs text-stone-500">Open the review month to make changes.</p>}
      {comparison ? <InvoiceComparison {...comparison} confirmed={confirmed} provisional={item.g2a ?? partner?.g2a}/> : timing ? <TimingComparison item={item}/> : paired && partner ? <NoteComparison book={item.books?item:partner} portal={item.books?partner:item} confirmed={confirmed}/> : <ReviewSummary item={item} candidate={candidate}/>}
      {corroborated && <p className="mt-3 text-xs text-stone-600">GSTR-2A and 2B agree on the reference, date and amounts.</p>}
      <SupplierEvidence timing={timing} key={run.run.id+item.key} runId={run.run.id} item={paired && partner?.books ? partner : item} scope={scope} preview={!!onPreview || !!readOnly} />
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
export type PreviewDecision = (key:string, decision:"accept"|"hold"|"reopen", note:string,partner?:string)=>void;
const deltaText = (n:number) => (n>0 ? "+" : n<0 ? "−" : "") + money(Math.abs(n)/100);
const cents = (n:number) => Math.round(n*100);
const delta = (a:number,b:number) => cents(a)-cents(b);
const doubleTaxable = (item:GstItem) => taxableDiff(item) && !!item.books && !!item.g2b &&
  item.g2b.tax.taxable > 0 && Math.abs(delta(item.books.tax.taxable,2*item.g2b.tax.taxable)) <= 100;
function bookingDate(side: Side) {
  return side.raw?.voucherDate ? fmtDate(side.raw.voucherDate) : side.period ? periodLabel(side.period) : "Date unavailable";
}
const decisionName = (i:GstItem) => i.decision?.pairedWith && i.decision.decision==="accept" ? "Match confirmed" : i.decision?.decision==="accept" ? "Reviewed" : DECISION_LABEL[i.decision?.decision ?? ""];

function InvoiceRow({item:i,candidate,open}:{item:GstItem;candidate?:GstItem;open:()=>void}) {
  const paired=!!candidate && candidate.key===i.pairKey && candidate.pairKey===i.key && reviewPairs([i,candidate]).has(i);
  const {books:a,portal:b}=comparisonSides(i,paired?candidate:undefined);
  const books = a && !legacyDuplicate(i) ? taxOf(a)! : undefined;
  const portal = taxOf(b);
  const gap = books!==undefined && portal!==undefined ? delta(books,portal) : undefined;
  const voucher = a?.voucherNumber && a.voucherNumber!==i.invoiceNo ? a.voucherNumber : null;
  const status = statusOf(i);
  const context = crossMonth(i) ? "Tally "+periodLabel(a!.period!)+" · 2B "+periodLabel(i.g2b!.period!)
    : isDateOnly(i) ? "2B "+fmtDate(i.g2b?.invoiceDate)
    : i.matchType==="fuzzy" ? "Approximate link" : "";
  const comparison=invoiceComparison(i,paired?candidate:undefined);
  const issue = comparison && i.decision?.pairedWith && i.decision.decision==="accept" ? "Invoice numbers differ" : comparison ? referenceDiff(comparison.a.invoiceNo,comparison.b.invoiceNo).title : timingOnly(i) ? "Matched across months" : paired ? (i.decision?.pairedWith?"Debit / credit note":"Possible note match") : candidate && candidate.gstin!==i.gstin ? "Check GSTIN" : taxableDiff(i) ? "Taxable value "+deltaText(delta(a!.tax.taxable,i.g2b!.tax.taxable)) : status;
  const review = i.decision && i.decision.decision!=="reopen" ? decisionName(i) : null;
  const source = i.g2b || paired ? "2B" : i.g2a ? "2A" : "Portal";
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
      {paired || comparison ? <span className="block text-xs text-stone-600">2B · {b?.invoiceNo}</span> : candidate && <span className="block text-xs text-amber-900">{i.bucket==="valueDiff" ? "Possible swap with 2B "+candidate.g2b?.invoiceNo : "Possible "+(candidate.books ? "Tally" : "2B")+" match · "+candidate.invoiceNo}</span>}
      {context && !comparison && <span className="block text-xs text-stone-600">{context}</span>}
      {review && <span className="mt-1 block w-fit whitespace-nowrap rounded bg-stone-100 px-1.5 py-0.5 text-xs">{review}</span>}
    </span>
    <span className="inv-value tabular-nums"><span className="inv-label">Tally</span>{legacyDuplicate(i)?"Unverified":money(books)}</span>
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
  const pairs=useMemo(()=>reviewPairs(run.items),[run.items]);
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
        {items.slice(start,start+PAGE).map((item,n)=><InvoiceRow key={item.key+"-"+n} item={item} candidate={pairs.get(item) ?? hints.get(item)} open={()=>setIndex(start+n)}/>)}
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
    {selected && index!==null && <ItemDrawer partner={pairs.get(selected)} candidate={pairs.get(selected) ?? hints.get(selected)} key={selected.key} item={selected} run={run} scope={scope} onPreview={onPreview}
      onClose={()=>setIndex(null)} onSaved={async()=>{await onChanged();setIndex(null);}}
      onStep={{go:d=>{const next=index+d;if(items[next]){setIndex(next);if(Math.floor(next/PAGE)!==current-1)changePage(Math.floor(next/PAGE)+1);}},pos:index+1,total:items.length}}/>}
  </>;
}

// ------------------------------------------------------------ supplier panel
function supplierMessage(name:string,period:string,rows:GstItem[],pairs:Map<GstItem,GstItem>,hints:Map<GstItem,GstItem>) {
  const questions:string[]=[];
  for(const i of rows) {
    const partner=pairs.get(i);
    if(isTestEntry(i) || (partner && isTestEntry(partner)) || i.flags.includes("rcm") || i.books?.rcm || i.g2b?.rcm) continue;
    const comparison=invoiceComparison(i,partner);
    if(comparison) {
      const {a,b}=comparison;
      questions.push(`Could you confirm the invoice number for ${fmtDate(a.invoiceDate)}? Our records show ${a.invoiceNo} and GSTR-2B shows ${b.invoiceNo}.`);
    } else if(partner && i.docType==="crn" && i.books && partner.g2b) {
      questions.push(`Could you confirm whether credit note ${partner.g2b.invoiceNo} relates to our debit note ${i.books.voucherNumber}?`);
    } else if(!hints.has(i) && !i.pairKey && !i.g2a && i.docType==="inv" && (taxOf(i.books)??0)>0 &&
      ["booksOnly","rule37A"].includes(i.bucket) && i.gstin?.length===15) {
      questions.push(`Could you confirm the reporting period and recipient GSTIN for invoice ${i.invoiceNo} dated ${fmtDate(i.invoiceDate)}?`);
    }
  }
  if(!questions.length) return "";
  return [name ? "Hello "+name+"," : "Hello,", "We’re reconciling purchases for "+periodLabel(period)+".",...questions,"Thank you."].join("\n\n");
}

export function SupplierPanel({run,gstin,scope,onClose,onStep,onChanged,onPreview,historyOnly}:{
  run:GstRun; gstin:string; scope:GstScopeInput; onClose:()=>void; onChanged:()=>Promise<void>;
  onPreview?:PreviewDecision; historyOnly:boolean;
  onStep:{go:(d:-1|1)=>void;pos:number;total:number};
}) {
  const [page,setPage]=useState<"overview"|"message"|"matched"|"other"|"breakdown">("overview");
  const [selected,setSelected]=useState("");
  const [query,setQuery]=useState("");
  const [edit,setEdit]=useState<{source:string;text:string}|null>(null);
  const [copied,setCopied]=useState("");
  const items=run.items;
  const pairs=reviewPairs(items);
  const hints=possibleReferences(items);
  const actions=supplierActions(items,run.run.periods);
  const group=(rows:GstItem[])=>{
    const visible=new Set(rows);
    return rows.filter(i=>!i.g2b || !visible.has(pairs.get(i)!));
  };
  const problems=group(actions).sort((a,b)=>riskOf(b)+unclaimedOf(b)-riskOf(a)-unclaimedOf(a));
  const matched=items.filter(i=>i.bucket==="matched");
  const context=group(items.filter(i=>i.bucket!=="matched" && !actions.includes(i)));
  const name=items.map(nameOf).find(Boolean) || "";
  const current=items.find(i=>i.key===selected);
  const single=run.run.periods.length===1;
  const message=single ? supplierMessage(name,run.run.periods[0],problems,pairs,hints) : "";
  const draft=edit?.source===message?edit.text:message;
  const go=(target:typeof page)=>{setPage(target);setQuery("");setCopied("");};
  const back=()=>go("overview");
  const copy=async(text:string,kind:string)=>{
    try { await navigator.clipboard.writeText(text); setCopied(kind); }
    catch {setCopied("failed");}
  };
  useEffect(()=>{
    if(page!=="overview" || selected) return;
    function move(e:KeyboardEvent) {
      if(e.key==="ArrowDown" && onStep.pos<onStep.total){e.preventDefault();onStep.go(1);}
      if(e.key==="ArrowUp" && onStep.pos>1){e.preventDefault();onStep.go(-1);}
    }
    window.addEventListener("keydown",move);
    return ()=>window.removeEventListener("keydown",move);
  },[page,selected,onStep]);
  if(current) {
    const returnToList=()=>{setSelected("");if(page==="other" && !context.length) back();};
    return <ItemDrawer key={current.key} item={current} partner={pairs.get(current)}
      candidate={pairs.get(current)??hints.get(current)} run={run} scope={scope}
      back={returnToList} backLabel={page==="matched"?"Back to matched invoices":page==="other"?"Back to other records":undefined} onClose={returnToList} onPreview={onPreview ? (...args)=>{onPreview(...args);setEdit(null);back();} : undefined}
      readOnly={historyOnly || !run.run.periods.includes(current.period)}
      onSaved={async()=>{await onChanged();setEdit(null);returnToList();back();}}/>;
  }

  // How this supplier stands, one line per status.
  const byStatus = page!=="breakdown" ? [] : Array.from(items.reduce((m, i) => {
    const k = statusOf(i);
    const cur = m.get(k) ?? { label: k, tone: i.bucket === "matched" ? "ok" as Tone : nextStep(i).tone, count: 0, tally: 0, filed: 0, provisional:0, has2A:false, incomplete:false, hasBooks:false, hasPortal:false, money: 0 };
    cur.count += 1;
    const scoped=supplierTax(i,run.run.periods);
    if (scoped!==null || legacyDuplicate(i)) {
      cur.hasBooks=true;
      if(legacyDuplicate(i)) cur.incomplete=true;
      else cur.tally += scoped!/100;
    }
    if (i.g2b && run.run.periods.includes(i.g2b.period ?? i.period)) {
      cur.hasPortal=true;
      cur.filed += documentTax(i,"g2b")/100;
    }
    if(i.g2a && run.run.periods.includes(i.g2a.period ?? i.period)){
      cur.has2A=true;
      cur.provisional+=documentTax(i,"g2a")/100;
    }
    cur.money += riskOf(i) + unclaimedOf(i);
    return m.set(k, cur);
  }, new Map<string, { label: string; tone: Tone; count: number; tally: number; filed: number; provisional:number;has2A:boolean;incomplete:boolean;hasBooks:boolean; hasPortal:boolean; money: number }>()).values())
    .sort((a, b) => (a.label === "Matched" ? -1 : b.label === "Matched" ? 1 : b.money - a.money));

  const row=(item:GstItem)=>{
    const partner=pairs.get(item);
    const compare=invoiceComparison(item,partner);
    const ref=compare ? compare.a.invoiceNo+" ↔ "+compare.b.invoiceNo
      : partner ? (item.books?.voucherNumber || item.invoiceNo)+" ↔ "+partner.invoiceNo : item.invoiceNo;
    const label=page==="matched" ? item.invoiceNo : page==="other" ?
      (!run.run.periods.includes(item.period)?"Review in "+periodLabel(item.period):decisionName(item)||statusOf(item))
      : compare ? referenceDiff(compare.a.invoiceNo,compare.b.invoiceNo).title
      : partner ? "Possible note match" : timingOnly(item) ? "Matched across months" : nextStep(item).label;
    const amount=legacyDuplicate(item)?undefined:taxOf(item.books ?? item.g2b ?? item.g2a);
    const gap=compare ? Math.abs(delta(taxOf(compare.a)!,taxOf(compare.b)!)) : null;
    return <li key={item.key}>
      <button type="button" onClick={()=>setSelected(item.key)}
        className="grid w-full grid-cols-[minmax(0,1fr)_auto_14px] items-center gap-2 px-3 py-3.5 text-left text-[13px] hover:bg-stone-50 sm:gap-4">
        <span className="min-w-0 [overflow-wrap:anywhere]">
          <span className="block font-semibold">{label}{isTestEntry(item)?" · Test entry":""}</span>
          {page!=="matched" && <span className="mt-1 block text-xs">{ref}</span>}
          <span className="mt-1 block text-xs text-stone-500">{fmtDate(item.invoiceDate)}</span>
        </span>
        <span className="text-right text-xs tabular-nums"><span className="block font-medium">{money(amount)} GST</span>
          {gap!==null && <span className="mt-1 block text-stone-600">{gap?money(gap/100)+" difference":"GST matches"}</span>}
        </span>
        <ChevronRight size={14} className="text-stone-400"/>
      </button>
    </li>;
  };
  const section=(target:typeof page,label:string,count?:number)=>
    <button type="button" className="flex w-full items-center gap-2 py-3 text-left text-[13px] font-medium hover:text-emerald-800" onClick={()=>go(target)}>
      {label}<span className="ml-auto text-stone-500">{count}</span><ChevronRight size={15} className="text-stone-400"/>
    </button>;
  const filtered=(page==="matched"?matched:context).filter(i=>[i.invoiceNo,i.books?.voucherNumber,i.g2b?.invoiceNo,pairs.get(i)?.invoiceNo,fmtDate(i.invoiceDate)]
    .some(value=>value?.toLowerCase().includes(query.trim().toLowerCase())));
  const title={overview:"",message:"Draft message",matched:"Matched invoices",other:"Other records",breakdown:"GST breakdown"}[page];
  return <Drawer key={page} open onClose={page==="overview"?onClose:back} title={name||"Supplier"}
    subtitle={<><button type="button" title="Copy GSTIN" onClick={()=>copy(gstin,"gstin")} className="inline-flex items-center gap-1">{gstin}{copied==="gstin"?<Check size={12}/>:<Copy size={12}/>}</button> · {single?periodLabel(run.run.periods[0]):"All reconciled months"}</>}
    footer={page==="overview"?<div className="flex flex-wrap items-center gap-2">
      <button className={btn} disabled={onStep.pos===1} onClick={()=>onStep.go(-1)} aria-label="Previous supplier"><ChevronLeft size={15}/></button>
      <span className="text-xs text-stone-600">{onStep.pos} of {onStep.total}</span>
      <button className={btn} disabled={onStep.pos===onStep.total} onClick={()=>onStep.go(1)} aria-label="Next supplier"><ChevronRight size={15}/></button>
      {message && <button className={btnPrimary+" ml-auto"} onClick={()=>go("message")}>Draft message</button>}
    </div>:page==="message"?<div className="flex items-center justify-between gap-2">
      <button className={btn} onClick={back}>Back</button>
      <button className={btnPrimary} disabled={!draft.trim()} onClick={()=>copy(draft,"message")}>
        {copied==="message"?<><Check size={14}/>Copied</>:<><Copy size={14}/>Copy message</>}
      </button></div>:undefined}>
    {page!=="overview" && <>
      <button className="mb-4 flex items-center gap-1 text-xs font-medium text-stone-600" onClick={back}><ChevronLeft size={14}/>Back to supplier</button>
      <h3 className="mb-3 text-base font-semibold">{title}</h3>
    </>}
    {copied==="failed" && <p role="alert" className="mb-2 text-xs text-amber-900">Copy failed. Select the text and copy it manually.</p>}
    {page==="overview" && <>
      {matched.length===items.length ? <p className="flex items-center gap-2 rounded-lg bg-emerald-50 p-3 text-sm font-medium text-emerald-800"><Check size={16}/>All invoices matched</p>
        : <div className="mb-5 grid grid-cols-2 divide-x divide-stone-200 rounded-xl bg-stone-50 py-3">
          <div className="px-4 text-xs text-stone-600">Matched<strong className="mt-1 block text-xl text-emerald-800">{matched.length}</strong></div>
          <div className="px-4 text-xs text-stone-600">Needs review<strong className="mt-1 block text-xl text-stone-900">{problems.length}</strong></div>
        </div>}
      {problems.length>0 && <ul className="divide-y divide-stone-200 overflow-hidden rounded-xl border border-stone-200">{problems.map(row)}</ul>}
      <div className="mt-4 divide-y divide-stone-200">
        {!!context.length && section("other","On hold, reviewed or other months",context.length)}
        {!!matched.length && section("matched","View matched invoices",matched.length)}
        {section("breakdown","View GST breakdown")}
      </div>
    </>}
    {page==="message" && <>
      <textarea aria-label="Supplier message" className="min-h-64 w-full resize-y rounded-xl border border-stone-300 p-4 text-[13px] leading-relaxed focus:outline-emerald-800"
        rows={Math.min(20,draft.split("\n").length+3)} value={draft} onChange={e=>{setEdit({source:message,text:e.target.value});setCopied("");}}/>
      <p className="mt-2 text-xs text-stone-600">Copy into WhatsApp or email. Nothing is sent here.</p>
    </>}
    {(page==="matched" || page==="other") && <>
      <input type="search" aria-label="Search supplier invoices" placeholder="Search by number or date" className={inputCls+" mb-3 w-full"} value={query} onChange={e=>setQuery(e.target.value)}/>
      {filtered.length?<ul className="divide-y divide-stone-200">{filtered.map(row)}</ul>:<p className="text-sm">No records found.</p>}
    </>}
    {page==="breakdown" && (
      <div className="overflow-x-auto rounded-[10px] border border-[#ece6dc] text-[12.5px] tabular-nums">
        <div className="grid min-w-[510px] grid-cols-[minmax(110px,1fr)_54px_repeat(3,minmax(106px,1fr))] bg-[#f7f4ef] px-2 py-2 text-[10px] sm:text-xs font-semibold text-[#3d3530]">
          <span>Status</span><span className="text-right">Records</span><span className="text-right">GST in Tally</span><span className="text-right">GST in 2A</span><span className="text-right">GST in 2B</span>
        </div>
        {byStatus.map((s) => (
          <div key={s.label} className="grid min-w-[510px] grid-cols-[minmax(110px,1fr)_54px_repeat(3,minmax(106px,1fr))] border-t border-[#ece6dc] px-2 py-2 text-[10px] sm:text-xs [overflow-wrap:anywhere]">
            <span className={`font-medium ${TONE_TEXT[s.tone]}`}>{s.label}</span>
            <span className="text-right text-[#1a1a1a]">{s.count}</span>
            <span className="text-right text-[#1a1a1a]">{s.incomplete?"Unverified":s.hasBooks ? money(s.tally) : "—"}</span>
            <span className="text-right">{s.has2A ? money(s.provisional) : "—"}</span>
            <span className="text-right text-[#1a1a1a]">{s.hasPortal ? money(s.filed) : "—"}</span>
          </div>
        ))}
      </div>

    )}
  </Drawer>;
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

const summaryGroups = [
  ["check","Invoice checks","Check missing entries, amounts and references"],
  ["rcm","Reverse charge","Check liability, payment and ITC records"],
  ["timing","Different months","Compare booking and reporting periods"],
  ["hold","On hold","Follow up on pending checks"],
  ["done","Reviewed","View completed decisions"],
  ["matched","Matched","View matching records"],
  ["related","Other periods","View linked records"],
];

function InvoiceSummary({rows,recordCount,openGroup,needs}:{
  rows:SummaryRow[]; needs:boolean; recordCount:number; openGroup:(group:string,detail?:string)=>void;
}) {
  return <section aria-label="Invoice summary" className="inv-summary rounded-xl border border-stone-200 bg-white text-xs">
    <header className="flex flex-wrap items-center justify-between gap-1 px-4 py-3">
      <strong className="text-sm">{rows.length} {needs ? (rows.length===1?"review":"reviews") : (rows.length===1?"row":"rows")} in this view</strong>
      {recordCount>rows.length && <span className="text-stone-600">{recordCount} records · {recordCount-rows.length} {recordCount-rows.length===1?"pair":"pairs"} grouped</span>}
    </header>
    {summaryGroups.map(([group,title,action])=>{
      const subset=rows.filter(r=>r.group===group);
      if(!subset.length) return null;
      const details=new Map<string,SummaryRow[]>();
      for(const row of subset) {
        const key=row.label+"|"+row.metric;
        if(!details.has(key)) details.set(key,[]);
        details.get(key)!.push(row);
      }
      return <details key={group} className="group border-t border-stone-200">
        <summary className="flex cursor-pointer list-none items-center gap-3 px-4 py-3 hover:bg-stone-50">
          <ChevronRight size={15} className="shrink-0 text-stone-500 group-open:rotate-90"/>
          <span className="flex flex-1 flex-col gap-1 sm:flex-row sm:items-center sm:gap-4">
            <strong className="text-[13px] sm:w-40">{title}</strong>
            <span className="text-stone-600">{action}</span>
          </span>
          <strong className="text-sm tabular-nums">{subset.length}</strong>
        </summary>
        <div className="bg-stone-50 px-4 sm:pl-11">
          {Array.from(details.entries()).sort((a,b)=>b[1].length-a[1].length).map(([key,list])=>{
            const {label,metric}=list[0];
            const amount=list.every(r=>r.value>=0) ? list.reduce((n,r)=>n+r.value,0)/100 : undefined;
            return <button key={key} className="flex w-full items-center gap-2 border-t border-stone-200 py-2.5 text-left hover:text-emerald-800"
              onClick={()=>openGroup(group,key)}>
              <span className="flex flex-1 flex-col gap-1 sm:flex-row sm:justify-between">
                <span className="font-medium">{label} ({list.length})</span>
                <span className="text-stone-600">{metric} <b className="inline-block text-stone-800 tabular-nums sm:min-w-28 sm:text-right">{money(amount)}</b></span>
              </span><ChevronRight size={14}/>
            </button>;
          })}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-stone-200 py-2.5">
            <span className="text-stone-600">{group==="rcm"?"Compare with GSTR-3B 3.1(d). Payment isn’t verified.":"One reason per row. Amounts shown without signs."}</span>
            <button className="ml-auto flex items-center gap-1 font-semibold text-emerald-800" onClick={()=>openGroup(group)}>View all {subset.length}<ArrowRight size={14}/></button>
          </div>
        </div>
      </details>;
    })}
  </section>;
}
type SummaryRow = ReturnType<typeof summaryDetail> & {group:string;item:GstItem};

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
  const [focus,setFocus]=useState<{group:string;detail?:string}|null>(null);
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
  const aboveGap=(i:GstItem)=>!minGap || gstMagnitude(i,"gap",1,pairs.get(i))>Math.round(Number(minGap)*100);
  const pairs=reviewPairs(run.items);
  const searched = run.items.filter(i=>{
    const partner=pairs.get(i);
    return (includes(i) || !!partner && includes(partner)) && aboveGap(i);
  });
  const references = related.filter(i=>includes(i) && aboveGap(i));
  const dataset = main==="related" ? references : searched.filter(i=>inFilter(i,main));
  const matches = (i:GstItem,id:string) => !id || (id==="double" ? doubleTaxable(i)
    : id.startsWith("status:") ? !!issues.get(i)?.includes(id.slice(7)) : inFilter(i,id));
  const scopeRows=main==="related" ? related : run.items.filter(i=>inFilter(i,main));
  const menu=issueMenu(scopeRows,issues,main==="needs",matches);
  const selectedLabel=menu.flatMap(g=>g.options).find(([id])=>id===selectedReason)?.[1];
  // A decision can remove the last record in an active category.
  const emptyLabel=selectedReason && !selectedLabel ?
    reviewCategories.find(([id])=>id===selectedReason)?.[1] ??
    ({cross:"Cross-month links",double:"Possible doubled taxable value","g:chase":"Unlinked Tally records"} as Record<string,string>)[selectedReason] ??
    selectedReason.replace("status:","") : "";
  const rank = (i:GstItem) => ["check","rcm","timing","hold","done","matched"].indexOf(reviewQueue(i));
  const amount = (i:GstItem) => sort==="value" ? invoiceValue(i,pairs.get(i)) : gstMagnitude(i,sort,1,pairs.get(i));
  const filtered=dataset.filter(i=>matches(i,selectedReason));
  const visible=new Set(filtered);
  const grouped = filtered.filter(i=>!i.g2b || !visible.has(pairs.get(i)!)).sort((a,b)=>
    (sort==="priority" ? rank(a)-rank(b) : sort==="date" ? (b.invoiceDate||"").localeCompare(a.invoiceDate||"") : 0) ||
    (sort==="supplier" || sort==="date" ? 0 : amount(b)-amount(a)) ||
    nameOf(a).localeCompare(nameOf(b)) || a.invoiceNo.localeCompare(b.invoiceNo,undefined,{numeric:true}));
  const rows=grouped.map(item=>({item,group:main==="related"?"related":reviewQueue(item),
    ...summaryDetail(item,issues.get(item)??[],pairs.get(item))})).filter(row=>!focus ||
      (row.group===focus.group && (!focus.detail || focus.detail===row.label+"|"+row.metric)));
  const items=rows.map(r=>r.item);
  const shown=new Set(items);
  const records=filtered.filter(i=>shown.has(i) || !!i.g2b && shown.has(pairs.get(i)!));
  const selectReason = (id:string)=>{setFocus(null);setReason(id);onBucket(main);};
  const doubled = items.filter(doubleTaxable).length;
  const reset = ()=>{setQuery("");setSupplier("");setSupplierQuery("");setThreshold("");setCustom("");setSort("priority");selectReason("");};
  const filters = [minGap && "GST diff. > ₹"+minGap,
    supplier && supplierMap.get(supplier), ({tally:"Highest Tally GST",portal:"Highest portal GST",gap:"Largest GST difference",value:"Highest value (taxable + GST)",date:"Newest first",supplier:"Supplier A–Z"} as Record<string,string>)[sort]].filter(Boolean);
  const showLinks = main!=="related" && references.length>0 && !!(supplier||q);
  const toggle = (id:"filters"|"summary")=>setPanel(panel===id ? null : id);
  return <div className="space-y-3">
    <div className="grid grid-cols-2 items-center gap-2 sm:flex sm:flex-wrap">
      <select aria-label="Invoice status" className={inputCls+" !h-9 min-w-0 w-full max-sm:col-span-2 sm:!w-44 !font-semibold"} value={main}
        onChange={e=>{setFocus(null);setReason("");onBucket(e.target.value);}}>
        {tabs.map(([id,label])=><option key={id} value={id}>{label} ({id==="related" ? references.length : searched.filter(i=>inFilter(i,id)).length})</option>)}
      </select>
        <select disabled={!menu.length && !selectedReason} aria-label="Issue type" title={selectedLabel || emptyLabel || "All issue types"} className={inputCls+" !h-9 min-w-0 truncate w-full sm:!w-72 max-sm:col-span-2 max-sm:!px-1.5"} value={selectedReason}
          onChange={e=>selectReason(e.target.value)}>
          <option value="">All issue types</option>
          {emptyLabel && <option value={selectedReason}>{emptyLabel} (0)</option>}
          {menu.map(group=><optgroup key={group.label} label={group.label}>
            {group.options.map(([id,label])=>{
              const count=dataset.filter(i=>matches(i,id)).length;
              return <option key={id} value={id} disabled={!count && id!==selectedReason}>{label} ({count})</option>;
            })}
          </optgroup>)}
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
    {panel==="summary" && <InvoiceSummary needs={main==="needs"} rows={rows} recordCount={records.length}
      openGroup={(group,detail)=>{setFocus({group,detail});setPanel(null);}}/>}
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
    <div className="flex flex-wrap items-center gap-2 text-xs text-stone-600">
      <span className={panel==="summary"?"sr-only":""} aria-live="polite">{showLinks && !items.length ? "No matches in this list" : records.length+(records.length===1?" record":" records")+(records.length!==items.length ? " · "+items.length+(main==="needs" ? (items.length===1?" review":" reviews") : (items.length===1?" row":" rows")) : "")}</span>
      {panel!=="filters" && filters.map((label,index)=><span key={index} className="max-w-full truncate rounded bg-stone-200/70 px-2 py-1">{label}</span>)}
      {focus && <button onClick={()=>setFocus(null)} className="rounded-md bg-emerald-50 px-2 py-1 font-medium text-emerald-900">
        {focus.detail?.split("|").join(" · ") ?? summaryGroups.find(g=>g[0]===focus.group)?.[1]} ×
      </button>}
      {(query||selectedReason||focus||filters.length>0) && <button onClick={reset} className="font-medium text-emerald-800 underline">Clear</button>}
    </div>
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
