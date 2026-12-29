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

// Matched status comes from the saved run. These labels explain the observed tax amounts.
export function gstMatchKind(i:GstItem) {
  const a=i.books,b=i.g2b;
  if(!a || !b || a.duplicateBookings?.length) return "Other";
  const components=["cgst","sgst","igst","cess"] as const;
  if(components.some(k=>!Number.isFinite(a.tax[k])||!Number.isFinite(b.tax[k]))) return "Other";
  if(components.every(k=>paise(a.tax[k])===paise(b.tax[k]))) return "Exact GST";
  if(i.docType!=="inv" || !a.invoiceNo || a.invoiceNo!==b.invoiceNo ||
    !a.invoiceDate || a.invoiceDate!==b.invoiceDate || !a.tax.taxable ||
    paise(a.tax.taxable)!==paise(b.tax.taxable) || a.raw?.taxableValueVerified===false ||
    a.raw?.baseReview || a.rcm || b.rcm || i.flags.length) return "Other";
  const rounds=components.every(k=>paise(a.tax[k])===Math.round(paise(b.tax[k])/100)*100);
  return rounds && documentTax(i,"books")===Math.round(documentTax(i,"g2b")/100)*100 ? "Rounding" : "Other";
}

export function supplierPosition(items:GstItem[],periods:string[]) {
  const books=items.filter(i=>supplierTax(i,periods)!==null ||
    (i.bucket==="duplicate" && !i.books?.duplicateBookings?.length && periods.includes(i.period)));
  const portal=items.filter(i=>i.g2b && periods.includes(i.g2b.period??i.period));
  const a=documentBreakdown(books,"books",periods),b=documentBreakdown(portal,"g2b");
  const tally=books.length && !a.incomplete?a.total:null;
  const reported=portal.length?b.total:null;
  return {tally,reported,gap:tally!==null && reported!==null?tally-reported:null,
    incomplete:a.incomplete,excluded:[...a.groups,...b.groups].some(g=>g.excluded)};
}


// Each reason is a net amount in paise. Keep the drill-down and its amount together.
export function supplierDifference<T extends {gap:number}>(groups:Map<string,T>,gap:number|null) {
  if(gap===null)return null;
  const entries=Array.from(groups).filter(([,g])=>g.gap!==0)
    .sort((a,b)=>Math.abs(b[1].gap)-Math.abs(a[1].gap));
  if(!entries.length||entries.reduce((sum,[,g])=>sum+g.gap,0)!==gap)return null;
  const directions=gap<0?[-1,1]:[1,-1];
  const sections=directions.map(sign=>({
    source:sign>0?"Tally":"GSTR-2B",
    entries:entries.filter(([,g])=>Math.sign(g.gap)===sign)
  })).filter(s=>s.entries.length);
  return {
    sections:sections.map(section=>({...section,
      subtotal:section.entries.reduce((sum,[,g])=>sum+Math.abs(g.gap),0)
    })),
    net:Math.abs(gap)
  };
}
