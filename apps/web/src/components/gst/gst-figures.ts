import type { GstItem, GstRun } from "@/lib/gst-client";

type Source = "books" | "g2b";
const paise = (value: number) => Math.round(value * 100);

// Document tax in the saved reconciliation, independent of the engine's ITC risk scores.
export function documentTax(item: GstItem, source: Source) {
  const side = item[source];
  if (!side) return 0;
  const {cgst, sgst, igst, cess} = side.tax;
  const tax = [cgst, sgst, igst, cess].reduce((sum, n) => sum + paise(n ?? 0), 0);
  // The bridge stores purchase debit notes as crn with unsigned tax amounts.
  return item.docType === "crn" ? -Math.abs(tax) : tax;
}

function category(i: GstItem, source: Source) {
  const side = i[source]!;
  if (side.rcm) return "rcm";
  if (source === "g2b" && side.itcAvailable === "N") return "unavailable";
  if (i.docType === "inv") return "invoice";
  if (i.docType === "crn") return "credit";
  if (i.docType === "dbn") return "debit";
  return "other";
}

export function documentBreakdown(items: GstItem[], source: Source) {
  const labels = {
    invoice: source === "books" ? "Purchase invoices" : "Supplier invoices",
    debit: "Supplier debit notes",
    credit: source === "books" ? "Less purchase debit notes" : "Less supplier credit notes",
    rcm: "Reverse charge",
    unavailable: "Marked unavailable",
    other: "Other document types",
  };
  const groups = (Object.keys(labels) as Array<keyof typeof labels>).map(key => {
    const rows = items.filter(i => i[source] && category(i,source) === key);
    const amount = rows.reduce((sum,i) => sum + documentTax(i,source),0);
    return {key, label:labels[key], rows, amount, excluded:["rcm","unavailable","other"].includes(key)};
  }).filter(g => g.rows.length > 0);
  const total = groups.reduce((sum,g) => g.excluded ? sum : sum + g.amount,0);
  return { source, groups, total };
}

export function sourceFigures(run: GstRun) {
  const {periods,totals} = run.run;
  const filed = totals.filed.filter(f => periods.includes(f.period));
  const complete = periods.length > 0 && periods.every(p =>
    filed.filter(f => f.period === p && Number.isFinite(f.declaredIn3B) && Number.isFinite(f.reversedIn3B)).length === 1
  ) && filed.length === periods.length;
  const gross = filed.reduce((s,f) => s + paise(f.declaredIn3B),0);
  const reversed = filed.reduce((s,f) => s + paise(f.reversedIn3B),0);
  return {
    books: documentBreakdown(run.items,"books"),
    portal: documentBreakdown(run.portalItems ?? run.items,"g2b"),
    return3B: complete ? {gross,reversed,net:gross-reversed} : null,
  };
}

// Keep a link visible in its reporting month when the next month's books
// become a full reconciliation period. Only the booking month owns its tax.
export function monthlyItems(rows: GstItem[], periods: string[]): GstItem[] {
  return rows.flatMap((row): GstItem[] => {
    if (periods.includes(row.period)) return [row];
    const {books,g2b} = row;
    if (!books?.period || !g2b?.period || !periods.includes(g2b.period) ||
        books.period <= g2b.period || row.matchType === "fuzzy" ||
        !books.invoiceDate || books.invoiceDate !== g2b.invoiceDate ||
        !["periodShift","ineligible"].includes(row.bucket)) return [];
    return [{...row,period:g2b.period,books:null,g2b:{...g2b,laterBooking:books},atRisk:0}];
  });
}
