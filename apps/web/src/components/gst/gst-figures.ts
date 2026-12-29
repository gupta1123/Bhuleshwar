import type { GstItem, GstRun } from "@/lib/gst-client";

type Source = "books" | "g2b";
const paise = (value: number) => Math.round(value * 100);

// Document tax in the saved reconciliation, independent of the engine's ITC risk scores.
export function documentTax(item: GstItem, source: Source | "g2a") {
  const side = item[source];
  if (!side) return 0;
  const {cgst, sgst, igst, cess} = side.tax;
  const tax = [cgst, sgst, igst, cess].reduce((sum, n) => sum + paise(n ?? 0), 0);
  // The bridge stores purchase debit notes as crn with unsigned tax amounts.
  return item.docType === "crn" ? -Math.abs(tax) : tax;
}

export function supplierTax(item:GstItem, periods:string[]) {
  if (!item.books || (item.bucket==="duplicate" && !item.books.duplicateBookings?.length)) return null;
  const vouchers=(item.books.duplicateBookings ?? [item.books]).filter(b=>periods.includes(b.period ?? item.period));
  return vouchers.length ? vouchers.reduce((sum,books)=>sum+documentTax({...item,books},"books"),0) : null;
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

export function documentBreakdown(items: GstItem[], source: Source, periods?:string[]) {
  const incomplete = source==="books" && items.some(i=>i.bucket==="duplicate" && !i.books?.duplicateBookings?.length);
  if(source==="books") items=items.flatMap(i=>i.books?.duplicateBookings?.map(books=>({...i,books})) ?? [i])
    .filter(i=>!periods || !i.books?.period && !i.period || periods.includes(i.books?.period ?? i.period));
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
  return { source, groups, total, incomplete };
}

export function sourceFigures(run: GstRun) {
  const {periods,totals} = run.run;
  const filed = totals.filed.filter(f => periods.includes(f.period));
  const complete = periods.length > 0 && periods.every(p =>
    filed.filter(f => f.period === p && Number.isFinite(f.declaredIn3B) && Number.isFinite(f.reversedIn3B)
      && Number.isFinite(f.reportedNetIn3B)).length === 1
  ) && filed.length === periods.length;
  const mismatch = complete && filed.some(f=>paise(f.declaredIn3B!) - paise(f.reversedIn3B!) !== paise(f.reportedNetIn3B!));
  const gross = filed.reduce((s,f) => s + paise(f.declaredIn3B!),0);
  const reversed = filed.reduce((s,f) => s + paise(f.reversedIn3B!),0);
  const net = filed.reduce((s,f) => s + paise(f.reportedNetIn3B!),0);
  return {
    books: documentBreakdown(run.bookItems ?? run.items,"books",periods),
    portal: documentBreakdown(run.portalItems ?? run.items,"g2b"),
    return3B: complete && !mismatch ? {gross,reversed,net} : null,
    returnIssue: mismatch ? "Reported 4C differs from 4A minus 4B. Check the saved return."
      : filed.some(f=>f.reportedNetIn3B===undefined) ? "This older result lacks reported 4C. Recalculate using saved data."
      : !complete ? "Saved GSTR-3B figures are incomplete." : null,
  };
}

// The engine assigns one review period. Portal totals and links follow the report date separately.
export function monthlyItems(rows: GstItem[], periods: string[]): GstItem[] {
  return rows.filter(row => periods.includes(row.period));
}
