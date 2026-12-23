"use client";

import { SupplierEvidence } from "./SupplierEvidence";
import { CalculationDetails } from "./CalculationDetails";
import { sourceFigures, documentTax, monthlyItems } from "./gst-figures";
import "./invoices.css";
import { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUpDown, CalendarDays, ChevronDown, BookOpen, ArrowRight, Check, ChevronLeft, ChevronRight, ClipboardCheck, Copy, Info, Scale, Search } from "lucide-react";
import {
  ago, DECISION_LABEL, fmtDate, gstCall, inr, inrShort, periodLabel,
  type GstItem, type GstRun, type GstScopeInput, type GstSide,
} from "@/lib/gst-client";
import { ACTIONS_ENABLED, Alert, btn, btnPrimary, card, Drawer, Empty, inputCls, Pill, TONE_TEXT, type Tone } from "./gst-ui";

// Some Tally ledgers use the GSTIN as the party name; that is not a name, so fall back to the portal's trade name.
const nameOf = (item: GstItem) => [item.books, item.g2b, item.g2a].map((s) => s?.supplierName?.trim() ?? "").find((n) => n && n.toUpperCase() !== item.gstin.toUpperCase()) ?? "";
const num = (value: unknown) => Number(value) || 0;
// One money format everywhere on the page: whole rupees, Indian grouping.
const rs = (value: unknown) => inr(Math.round(num(value)));

// What the person has to do, not what the matcher called it.
type Group = { id: string; label: string; hint: string; buckets: string[]; tone: Tone; dot: string };
const GROUPS: Group[] = [
  { id: "g:chase", label: "Missing in GSTR-2B", hint: "No corresponding 2B record in the selected period", buckets: ["booksOnly", "rule37A"], tone: "bad", dot: "#dd9a95" },
  { id: "g:books", label: "Check Tally bookings", hint: "Not booked in Tally, booked twice, or credit blocked", buckets: ["ineligible", "duplicate", "portalOnly", "reopened"], tone: "info", dot: "#8fc0e0" },
  { id: "g:amounts", label: "Amount or date mismatch", hint: "Filed by the supplier, but the tax or invoice date differs from Tally", buckets: ["valueDiff"], tone: "warn", dot: "#e3b667" },
  { id: "g:timing", label: "Different reporting month", hint: "The supplier filed it in another month", buckets: ["periodShift"], tone: "stone", dot: "#b8ac9a" },
];
const groupOf = (bucket: string) => GROUPS.find((g) => g.buckets.includes(bucket));
export const isDecided = (item: GstItem) => ["accept", "reject"].includes(item.decision?.decision ?? "");
const taxOf = (side: GstSide) => (side ? side.tax.cgst + side.tax.sgst + side.tax.igst + side.tax.cess : undefined);
function taxableDiff(item: GstItem) {
  return item.bucket === "valueDiff" && !!item.books && !!item.g2b &&
    Math.abs(Math.round(item.books.tax.taxable * 100) - Math.round(item.g2b.tax.taxable * 100)) > 100;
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
  if (taxableDiff(item)) return "Taxable value differs";
  if (item.bucket === "valueDiff") return isDateOnly(item) ? "Date differs" : "Amount differs";
  if (item.bucket === "portalOnly" && !item.g2b) return "GSTR-2A only";
  if (item.bucket === "portalOnly" && item.g2b?.rcm) return "Reverse charge";
  if (item.bucket === "portalOnly" && item.docType === "crn") return "Credit note";
  if (item.bucket === "portalOnly" && item.docType === "dbn") return "Supplier debit note";
  if (item.bucket === "booksOnly" && item.docType === "crn") return "Tally debit note";
  return ({
    matched: "Matched", booksOnly: "Tally only", rule37A: "Check 2B status", portalOnly: "Missing in Tally",
    duplicate: "Possible duplicate", ineligible: "Check eligibility", reopened: "Changed since last run", periodShift: "Different month",
  } as Record<string, string>)[item.bucket] ?? item.bucket;
}

function statusLead(item: GstItem) {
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
    valueDiff: "Compare the taxable value, individual tax amounts and dates with the source document.",
    booksOnly: "No portal match in the selected months. Check the invoice period, GSTIN and amendments before contacting the supplier.",
    rule37A: "In GSTR-2A but missing from GSTR-2B. Verify filing status separately.",
    duplicate: "Compare the vouchers before making any changes. Multiple entries may refer to the same invoice.",
    ineligible: "Review the restriction and supporting documents before adjusting credit.",
    reopened: "Compare the previous statement with the current record and any amendments.",
    periodShift: "The booking and reporting periods differ. Check whether credit was recorded previously.",
  } as Record<string,string>)[item.bucket] ?? item.reason;
}
function whyShort(item: GstItem) {
  if (item.g2b?.laterBooking) return "Booked in "+periodLabel(item.g2b.laterBooking.period!)+". Excluded from this month’s Tally total. Check the amounts below.";
  const prefix = item.matchType === "fuzzy" ? "Approximate link. Confirm the invoice number. " : "";
  return prefix + statusLead(item);
}
function nextStep(item: GstItem): { label: string; tone: Tone } {
  if (item.matchType === "fuzzy") return { label: "Confirm invoice number", tone: "warn" };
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
    ...run, items, portalItems,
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
  const open = items.filter(i => i.bucket !== "matched" && !isDecided(i));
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
            {cross > 0 && <button className={overviewLink+" mt-3"} onClick={()=>onOpen(items.some(extraCrossMonth) ? "cross" : "g:timing")}>{cross} linked to another GSTR-2B month <ArrowRight className="size-4"/></button>}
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
          onCross={()=>onOpen(items.some(extraCrossMonth) ? "cross" : "g:timing")}/>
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
  const valueOf = (name: string, side: Side, r: (typeof ROWS)[number]) => r.get(side) * (name === "Tally" ? times : 1);
  const rows = ROWS.filter((r) => !r.optional || cols.some(([, s]) => s && r.get(s) > 0));
  const dateDiff = both && !sameDate(item.books!.invoiceDate, portal!.invoiceDate);
  const grid = { gridTemplateColumns: `112px repeat(${cols.length}, minmax(145px,1fr))${both ? " minmax(145px,0.9fr)" : ""}` };
  const cell = "px-3 py-2";
  return (
    <div>
      {crossMonth(item) && <p className="mb-2 text-[13px] font-medium text-[#15614f]">Linked to {periodLabel(item.g2b!.period!)} GSTR-2B · Booked in {periodLabel(item.books!.period!)} Tally</p>}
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
              {base!==undefined && other!==undefined && <span className="text-amber-900">{deltaText(delta(base,other))}</span>}
            </div>
            {cols.map(([name,s])=>s && <div key={name} className="flex justify-between text-stone-600"><span>{name}</span><span>{money(valueOf(name,s,r))}</span></div>)}
          </div>;
        })}
        {both && <p className="text-xs text-stone-500">Difference = Tally − {portalName}</p>}
      </div>
      <div className="hidden sm:block overflow-x-auto rounded-[10px] border border-[#ece6dc] text-[12.5px] tabular-nums">
        <div className="grid bg-[#f7f4ef] text-[12px] font-semibold text-[#3d3530]" style={grid}>
          <div className={`${cell} border-b border-[#e0d8cc]`} />
          {cols.map(([name, side]) => <div key={name} className={`${cell} border-b border-l border-[#e0d8cc] text-right ${side ? "" : "text-[#b5a99a]"}`}>{side ? (name === "Tally" && times > 1 ? `Tally (booked ${times}×)` : name) : `${name}: not there`}</div>)}
          {both && <div className={`${cell} border-b border-l border-[#e0d8cc] text-right`} title={`Tally minus ${portalName}. Plus means the Tally amount is higher.`}>Difference<span className="block text-[11.5px] font-normal text-[#6b6157]">(Tally − {portalName.replace("GSTR-", "")})</span></div>}
        </div>
        <div className="grid border-b border-[#ece6dc]" style={grid}>
          <div className={`${cell} text-[#6b6157]`}>Invoice</div>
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
          const gap = both && differs(base, other) ? (base as number) - (other as number) : 0;
          return (
            <div key={r.label} className={`grid ${r.total ? "border-t border-[#e0d8cc] bg-[#fbfaf8] font-semibold" : row % 2 ? "bg-[#fdfcfa]" : ""}`} style={grid}>
              <div className={`${cell} ${r.total ? "text-[#1a1a1a]" : "text-[#6b6157]"}`}>{r.label}</div>
              {cols.map(([name, side], i) => {
                const value = side ? valueOf(name, side, r) : undefined;
                const diff = i > 0 && differs(base, value);
                return <div key={name} className={`${cell} text-right ${diff ? "font-semibold text-[#1a1a1a]" : side ? "text-[#1a1a1a]" : "text-[#b5a99a]"}`}>{money(value)}</div>;
              })}
              {both && <div className={`${cell} text-right ${gap ? "bg-[#fef2f2] font-semibold text-[#991b1b]" : "text-[#b5a99a]"}`}>{gap ? `${gap > 0 ? "+" : "−"}${money(Math.abs(gap))}` : "—"}</div>}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function ItemDrawer({ item, run, scope, onClose, onSaved, onStep, onPreview }: { onPreview?:PreviewDecision; item: GstItem | null; run: GstRun; scope: GstScopeInput; onClose: () => void; onSaved: () => void; onStep?: { go: (d: -1 | 1) => void; pos: number; total: number } }) {
  const [note, setNote] = useState(item?.decision?.note ?? "");
  const [saving, setSaving] = useState("");
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);

  // Up and down arrows walk through the list, like an inbox.
  useEffect(() => {
    if (!item || !onStep) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === "INPUT") return;
      if (e.key === "ArrowDown" && onStep.pos < onStep.total) { e.preventDefault(); onStep.go(1); }
      if (e.key === "ArrowUp" && onStep.pos > 1) { e.preventDefault(); onStep.go(-1); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [item, onStep]);

  async function decide(decision: "accept"|"hold"|"reopen") {
    if (!item) return;
    if (onPreview) { onPreview(item.key,decision,note); onClose(); return; }
    setSaving(decision); setError("");
    try {
      await gstCall("POST", "/api/gst/decisions", scope, { itemKey: item.key, runId: run.run.id, decision, note });
      setNote(""); onSaved();
    } catch (e) { setError(e instanceof Error ? e.message : "Could not save the decision."); } finally { setSaving(""); }
  }

  if (!item) return null;

  const canReview = (onPreview || ACTIONS_ENABLED) && item.bucket!=="matched";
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
            <p className="text-xs text-stone-600">{onPreview ? "Preview only · Changes reset on reload." : "Records a review decision only."}</p>
          </div>}
          <div className="flex flex-wrap items-center justify-between gap-2">
            {onStep && onStep.total>1 && <span className="flex items-center gap-2 text-[12px] text-[#6b6157]">
              <button title="Previous (↑)" disabled={onStep.pos <= 1} onClick={() => onStep.go(-1)} className={btn}><ChevronLeft className="h-3.5 w-3.5" />Previous</button>
              <span className="tabular-nums">{onStep.pos} of {onStep.total}</span>
              <button title="Next (↓)" disabled={onStep.pos >= onStep.total} onClick={() => onStep.go(1)} className={btn}>Next<ChevronRight className="h-3.5 w-3.5" /></button>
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
          ({ crn: "Credit note", dbn: "Debit note", imp: "Import", isd: "ISD credit" } as Record<string, string>)[item.docType],
          item.flags.includes("rcm") ? "Reverse charge" : "",
          item.flags.includes("amended") ? "Amended by supplier" : "",
        ].filter(Boolean);
        return (
          <section className={`rounded-lg border-l-[3px] bg-[#fbfaf8] px-4 py-3 ${TONE_EDGE_COLOR[step.tone]}`}>
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5">
              <h3 className={`text-[15px] font-semibold ${TONE_TEXT[step.tone]}`}>{step.label}</h3>
              <span className="text-[13px] font-medium">{item.invoiceNo}</span>
            </div>
            <div className="mt-1 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 text-[12.5px] text-[#3d3530]">
              <p>{whyShort(item)}{flags.length ? <span className="text-[#6b6157]"> ({flags.join(", ")})</span> : null}</p>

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
const decisionName = (i:GstItem) => i.decision?.decision==="accept" && i.decision.decided_by_name==="You (preview)" ? "Reviewed" : DECISION_LABEL[i.decision?.decision ?? ""];

function InvoiceRow({item:i,open}:{item:GstItem;open:()=>void}) {
  const a=i.books ?? i.g2b?.laterBooking, b=i.g2b ?? i.g2a;
  const books = a ? taxOf(a)!*timesBooked(i) : undefined;
  const portal = taxOf(b);
  const gap = books!==undefined && portal!==undefined ? delta(books,portal) : undefined;
  const voucher = a?.voucherNumber && a.voucherNumber!==i.invoiceNo ? a.voucherNumber : null;
  const status = statusOf(i);
  const context = crossMonth(i) ? "Tally "+periodLabel(a!.period!)+" · 2B "+periodLabel(i.g2b!.period!)
    : isDateOnly(i) ? "2B "+fmtDate(i.g2b?.invoiceDate)
    : i.matchType==="fuzzy" ? "Approximate link" : "";
  const issue = taxableDiff(i) ? "Taxable value "+deltaText(delta(a!.tax.taxable,i.g2b!.tax.taxable)) : status;
  const review = i.decision && i.decision.decision!=="reopen" ? decisionName(i) : null;
  const source = i.g2b ? "2B" : i.g2a ? "2A" : "Portal";
  return <button type="button" onClick={open}
    className="inv-row group grid w-full min-w-0 items-center gap-x-3 gap-y-2 border-t border-stone-100 px-4 py-3 text-left text-[13px] text-stone-800 hover:bg-[#faf8f4] focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-emerald-700">
    <span className="inv-supplier min-w-0">
      <span className="block truncate font-semibold" title={nameOf(i)}>{nameOf(i)||i.gstin||"Unknown supplier"}</span>
      {nameOf(i) && <span className="block truncate text-xs text-stone-500">{i.gstin}</span>}
    </span>
    <span className="inv-document min-w-0">
      <span className="block truncate font-medium" title={i.invoiceNo}>{i.invoiceNo||"No document number"}</span>
      <span className="block text-xs text-stone-500">{fmtDate(i.invoiceDate)}</span>
      {voucher && <span className="block truncate text-xs text-stone-500" title={voucher}>Voucher {voucher}</span>}
    </span>
    <span className="inv-issue min-w-0">
      <span className={"font-medium "+(i.bucket==="matched"?"text-emerald-800":taxableDiff(i)?"text-amber-900":"text-stone-800")}>{issue}</span>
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
  run:GstRun; items:GstItem[]; scope:GstScopeInput; onChanged:()=>void; onPreview?:PreviewDecision;
}) {
  const [index,setIndex] = useState<number|null>(null);
  const [page,setPage] = useState(1);
  const list = useRef<HTMLDivElement>(null);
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
          <span className="text-right" title="Tally minus portal">GST diff.</span><span/>
        </div>
        {items.slice(start,start+PAGE).map((item,n)=><InvoiceRow key={item.key+"-"+n} item={item} open={()=>setIndex(start+n)}/>)}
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
    {selected && index!==null && <ItemDrawer key={selected.key} item={selected} run={run} scope={scope} onPreview={onPreview}
      onClose={()=>setIndex(null)} onSaved={()=>{setIndex(null);onChanged();}}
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
  const stepGroups = Array.from(items.filter((i) => i.bucket !== "matched" && !isDecided(i)).reduce((m, i) => {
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
    ? { label: "Nothing to do", tone: "ok" as Tone, why: "No open differences for this supplier." }
    : stepGroups.length === 1
      ? { label: `${lead.step.label} (${count(lead.rows.length)})`, tone: lead.step.tone, why: statusLead(lead.rows[0]) || whyShort(lead.rows[0]) }
      : { label: `${lead.step.label} (${count(lead.rows.length)})`, tone: lead.step.tone,
          why: `Also: ${stepGroups.slice(1).map((g) => `${g.step.label.charAt(0).toLowerCase()}${g.step.label.slice(1)} (${g.rows.length})`).join(", ")}.` };
  const riskPeriods = problems.filter((i) => riskOf(i) >= 1).map((i) => i.period).sort();
  const lastDay = riskPeriods.length ? (() => { const [y, m] = riskPeriods[0].split("-").map(Number); return `30 Nov ${m >= 4 ? y + 1 : y}`; })() : "";

  // How this supplier stands, one line per status.
  const byStatus = Array.from(items.reduce((m, i) => {
    const k = statusOf(i);
    const cur = m.get(k) ?? { label: k, tone: i.bucket === "matched" ? "ok" as Tone : nextStep(i).tone, count: 0, tally: 0, filed: 0, money: 0 };
    cur.count += 1; cur.tally += documentTax(i,"books")/100; cur.filed += taxOf(i.g2b) ?? taxOf(i.g2a) ?? 0; cur.money += riskOf(i) + unclaimedOf(i);
    return m.set(k, cur);
  }, new Map<string, { label: string; tone: Tone; count: number; tally: number; filed: number; money: number }>()).values())
    .sort((a, b) => (a.label === "Matched" ? -1 : b.label === "Matched" ? 1 : b.money - a.money));

  const message = supplierMessage(name, run.run.periods[run.run.periods.length - 1] ?? items[0].period, problems);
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
            {isTestEntry(item) && <span className="ml-2"><Pill tone="warn">Test entry</Pill></span>}
            <span className="block text-[12px] text-[#6b6157]">{fmtDate(item.invoiceDate)} · <span className={TONE_TEXT[step.tone]}>{item.bucket === "matched" ? "Matched" : step.label}</span></span>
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

      <h4 className="mb-2 mt-5 text-[13px] font-semibold text-[#1a1a1a]">{periodLabel(items[0].period)}{run.run.periods.length > 1 ? " and other months shown" : ""}</h4>
      <div className="overflow-x-auto rounded-[10px] border border-[#ece6dc] text-[12.5px] tabular-nums">
        <div className="grid grid-cols-[minmax(0,1fr)_70px_110px_120px] bg-[#f7f4ef] px-3 py-2 text-[12px] font-semibold text-[#3d3530]">
          <span>Status</span><span className="text-right">Invoices</span><span className="text-right">GST in Tally</span><span className="text-right">Filed by supplier</span>
        </div>
        {byStatus.map((s) => (
          <div key={s.label} className="grid grid-cols-[minmax(0,1fr)_70px_110px_120px] border-t border-[#ece6dc] px-3 py-2">
            <span className={`font-medium ${TONE_TEXT[s.tone]}`}>{s.label}</span>
            <span className="text-right text-[#1a1a1a]">{s.count}</span>
            <span className="text-right text-[#1a1a1a]">{s.tally ? short(s.tally) : "—"}</span>
            <span className="text-right text-[#1a1a1a]">{s.filed ? short(s.filed) : "—"}</span>
          </div>
        ))}
      </div>

      {problems.length > 0 && (
        <>
          <h4 className="mb-2 mt-5 text-[13px] font-semibold text-[#1a1a1a]">Invoices that need action <span className="font-normal text-[#6b6157]">({problems.length})</span></h4>
          <ul className="divide-y divide-[#ece6dc] rounded-[10px] border border-[#ece6dc]">{problems.map(row)}</ul>
        </>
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

const groupRank = (i: GstItem) => { const idx = GROUPS.findIndex((g) => g.buckets.includes(i.bucket)); return idx < 0 ? 99 : idx; };
function crossMonth(i: GstItem) {
  const period = i.books?.period ?? i.g2b?.laterBooking?.period;
  return !!period && !!i.g2b?.period && period !== i.g2b.period;
}

function extraCrossMonth(i:GstItem) {
  return crossMonth(i) && (i.bucket !== "periodShift" || isDecided(i));
}

function inFilter(item: GstItem, full: string) {
  const [id, months] = full.split("@");
  if (months && !months.split(",").includes(item.period)) return false;
  if (id === "cross") return crossMonth(item);
  if (id === "all") return true;
  if (id === "needs") return item.bucket !== "matched" && !isDecided(item);
  if (id === "matched") return item.bucket === "matched";

  const group = GROUPS.find((g) => g.id === id);
  if (group) return group.buckets.includes(item.bucket) && !isDecided(item);
  return item.bucket === id;
}

export function ReviewView({ run, scope, bucket, onBucket, onChanged, onRun, onPreview, initialQuery = "" }: {
  onPreview?:PreviewDecision;
  run: GstRun | null; scope: GstScopeInput; bucket: string; onBucket: (id: string) => void; onChanged: () => void; onRun: () => void; initialQuery?: string;
}) {
  const [query,setQuery] = useState(initialQuery);
  const [supplier,setSupplier] = useState("");
  const [reason,setReason] = useState("");
  if (!run) return <NoRun onRun={onRun}/>;
  const tabs = [["needs","Needs review"],["matched","Matched"],["all","All"]];
  const main = tabs.some(([id])=>id===bucket) ? bucket : bucket==="cross" ? "all" : "needs";
  const selectedReason = reason || (main!==bucket ? bucket : "");
  const supplierMap = new Map<string,string>();
  for (const i of run.items) if(i.gstin) supplierMap.set(i.gstin,nameOf(i)||supplierMap.get(i.gstin)||i.gstin);
  const suppliers = Array.from(supplierMap).sort((a,b)=>a[1].localeCompare(b[1]));
  const q = query.toLowerCase().trim();
  const includes = (i:GstItem)=> (!supplier || i.gstin===supplier) && (!q ||
    [i.invoiceNo,i.gstin,nameOf(i),i.books?.voucherNumber,i.g2b?.invoiceNo,i.g2a?.invoiceNo].some(s=>s?.toLowerCase().includes(q)));
  const searched = run.items.filter(includes);
  const dataset = searched.filter(i=>inFilter(i,main));
  const statuses = Array.from(new Set(run.items.filter(i=>inFilter(i,main)).map(statusOf))).sort();
  const reasons = [
    ...GROUPS.filter(g=>main!=="matched" && run.items.some(i=>g.buckets.includes(i.bucket))).map(g=>[g.id,g.label]),
    ...(run.items.some(extraCrossMonth) || bucket==="cross" ? [["cross","Cross-month links"]] : []),
    ...statuses.filter(s=>s!=="Matched" && !["Different month","Taxable value differs"].includes(s)).map(s=>["status:"+s,s]),
    ...(run.items.some(doubleTaxable) && main!=="matched" ? [["double","Possible doubled taxable value"]] : []),
    ...(run.items.some(i=>i.decision?.decision==="hold") ? [["hold","On hold"]] : []),
    ...(main==="all" && run.items.some(isDecided) ? [["done","Reviewed"]] : []),
  ];
  if (selectedReason && !reasons.some(([id])=>id===selectedReason)) {
    reasons.push([selectedReason, selectedReason.startsWith("status:") ? selectedReason.slice(7) : selectedReason==="hold" ? "On hold" : "Reviewed"]);
  }
  const matches = (i:GstItem,id:string) => !id || (id==="double" ? doubleTaxable(i) : id==="done" ? isDecided(i)
    : id==="hold" ? i.decision?.decision==="hold" : id.startsWith("status:") ? statusOf(i)===id.slice(7)
    : GROUPS.some(g=>g.id===id) ? GROUPS.some(g=>g.id===id && g.buckets.includes(i.bucket)) : inFilter(i,id));
  const items = dataset.filter(i=>matches(i,selectedReason)).sort((a,b)=>
    groupRank(a)-groupRank(b) || statusOf(a).localeCompare(statusOf(b)) ||
    nameOf(a).localeCompare(nameOf(b)) || a.invoiceNo.localeCompare(b.invoiceNo,undefined,{numeric:true}));
  const doubled = items.filter(doubleTaxable).length;
  const reset = ()=>{setQuery("");setSupplier("");setReason("");onBucket(main);};
  return <div className="space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex max-w-full flex-wrap gap-1 rounded-xl border border-stone-200 bg-white p-1">
        {tabs.map(([id,label])=><button key={id} aria-pressed={main===id}
          onClick={()=>{setReason("");onBucket(id);}}
          className={"rounded-lg px-2 py-2 text-xs font-medium sm:px-3 "+(main===id?"bg-stone-800 text-white":"text-stone-600 hover:bg-stone-100")}>
          {label} <span className="opacity-75">{searched.filter(i=>inFilter(i,id)).length}</span>
        </button>)}
      </div>
      <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto sm:flex-wrap">
        <select aria-label="Review reason" title={reasons.find(([id])=>id===selectedReason)?.[1]} className={inputCls+" min-w-0 truncate sm:w-52"} value={selectedReason}
          onChange={e=>{setReason(e.target.value);if(!e.target.value)onBucket(main);}}>
          <option value="">All reasons</option>
          {reasons.map(([id,label])=>[id,label,dataset.filter(i=>matches(i,id)).length] as const)
            .filter(([id,,count])=>count || id===selectedReason).map(([id,label,count])=>
              <option key={id} value={id}>{label} ({count})</option>)}
        </select>
        <select aria-label="Supplier" title={supplierMap.get(supplier)} className={inputCls+" min-w-0 truncate sm:w-52"} value={supplier} onChange={e=>setSupplier(e.target.value)}>
          <option value="">All suppliers</option>
          {suppliers.map(([gstin,name])=><option key={gstin} value={gstin}>{name}{name===gstin?"":" · "+gstin}</option>)}
        </select>
        <label className="relative col-span-2 flex items-center">
          <Search className="pointer-events-none absolute left-2.5 size-3.5 text-stone-500"/>
          <input type="search" aria-label="Search invoices" value={query} onChange={e=>setQuery(e.target.value)}
            placeholder="Supplier, GSTIN or document" className={inputCls+" w-full !pl-8 sm:w-60"}/>
        </label>
      </div>
    </div>
    {doubled>0 && items.length>1 && <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-950">
      <span>In <b>{doubled} {doubled===1?"record":"records"}</b>, the Tally taxable value is about twice the GSTR-2B value. Check the import first.</span>
      {selectedReason!=="double" && <button className="font-medium underline underline-offset-2" onClick={()=>setReason("double")}>Show only these</button>}
    </div>}
    <div className="flex flex-wrap items-center justify-between gap-1 text-xs text-stone-600">
      <span aria-live="polite">{items.length} {items.length===1?"record":"records"} {(query||selectedReason||supplier) && <button onClick={reset} className="ml-2 font-medium text-emerald-800 underline">Clear filters</button>}</span>
      <span>GST diff. = Tally − portal · GSTR-2B unless marked 2A</span>
    </div>
    <ItemTable key={JSON.stringify([bucket,reason,supplier,query])} items={items} run={run} scope={scope} onPreview={onPreview} onChanged={onChanged}/>
  </div>;
}
