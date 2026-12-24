import type { GstItem, GstSide } from "@/lib/gst-client";

// Earlier bookings are evidence for the reporting period, never additional work.
export function relatedReports(all: GstItem[], monthly: GstItem[], periods: string[]) {
  const seen = new Set(monthly.map(i=>i.key));
  return all.filter(i=>!seen.has(i.key) && [i.g2b,i.g2a].some(s=>s?.period && periods.includes(s.period)));
}

function gst(side: GstSide) {
  if (!side) return 0;
  const {cgst,sgst,igst,cess} = side.tax;
  return [cgst,sgst,igst,cess].reduce((a,b)=>a+Math.round((b??0)*100),0);
}

export function uncertainBase(side: GstSide) {
  return !!side && ((side.tax.taxable===0 && gst(side)!==0) || (!!side.raw?.baseReview && !side.baseEvidence));
}

export function reviewQueue(i: GstItem) {
  if (i.bucket==="matched") return "matched";
  if (["accept","reject"].includes(i.decision?.decision ?? "")) return "done";
  if (i.decision?.decision==="hold") return "hold";
  if (i.bucket==="periodShift") return "timing";
  if (i.bucket==="portalOnly" && (i.g2b ?? i.g2a)?.rcm) return "rcm";
  return "check";
}

// Paise, for ordering only. A one-sided document has no measured difference.
export function gstMagnitude(i: GstItem, sort: string, copies = 1) {
  const books = i.books ?? i.g2b?.laterBooking ?? null;
  const portal = i.g2b ?? i.g2a;
  const a = gst(books)*copies, b = gst(portal);
  if (sort==="gap") return books && portal ? Math.abs(a-b) : -1;
  if (sort==="tally") return books ? Math.abs(a) : -1;
  if (sort==="portal") return portal ? Math.abs(b) : -1;
  return books && portal && i.bucket==="valueDiff" ? Math.abs(a-b) : Math.max(Math.abs(a),Math.abs(b));
}

// One mutually unique candidate only. This never changes the stored match or totals.
export function possibleReferences(items: GstItem[]) {
  const groups = new Map<string,GstItem[]>();
  const result = new Map<GstItem,GstItem>();
  for (const i of items) {
    const side = i.bucket==="booksOnly" ? i.books : i.bucket==="portalOnly" ? i.g2b : null;
    if (!side || i.docType!=="inv" || !i.gstin || !side.invoiceDate || !side.invoiceNo ||
        side.skippedBooking || side.rcm || i.flags.includes("rcm") || !side.tax.taxable || !gst(side)) continue;
    const id = [i.gstin,side.invoiceDate,Math.round(side.tax.taxable*100)].join("|");
    const group = groups.get(id) ?? [];
    group.push(i);
    groups.set(id,group);
  }
  for (const group of groups.values()) {
    if (group.length!==2) continue;
    const a = group.find(i=>i.bucket==="booksOnly"), b = group.find(i=>i.bucket==="portalOnly");
    if (!a?.books || !b?.g2b || a.books.invoiceNo===b.g2b.invoiceNo) continue;
    const x=a.books.tax,y=b.g2b.tax;
    if (Math.abs(gst(a.books)-gst(b.g2b))>100 ||
      (["cgst","sgst","igst","cess"] as const).some(k=>Math.abs(Math.round(x[k]*100)-Math.round(y[k]*100))>100)) continue;
    result.set(a,b);
    result.set(b,a);
  }
  // Never merge notes or differing GSTINs. Offer only mutually unique leads.
  const open=items.filter(i=>!result.has(i) && !i.flags.includes("rcm") &&
    (i.bucket==="booksOnly" && i.books || i.bucket==="portalOnly" && i.g2b && !i.g2b.skippedBooking));
  const candidates = new Map<GstItem,GstItem[]>();
  const clean=(n:string)=>n.toUpperCase().replace(/[^A-Z0-9]/g,"");
  for(const a of open) {
    if(!a.books || a.books.rcm || !a.books.invoiceNo || !a.books.invoiceDate || !gst(a.books)) continue;
    for(const b of open) {
      if(!b.g2b || b.g2b.rcm || !b.g2b.invoiceNo || !b.g2b.invoiceDate || a.docType!==b.docType) continue;
      const x=a.books,y=b.g2b;
      const identity=a.gstin!==b.gstin && (a.gstin?.length===14 || b.gstin?.length===14) &&
        a.gstin?.slice(0,12)===b.gstin?.slice(0,12) && clean(x.invoiceNo)===clean(y.invoiceNo) && x.invoiceDate===y.invoiceDate;
      const note=a.docType==="crn" && a.gstin && a.gstin===b.gstin &&
        Math.abs(Date.parse(x.invoiceDate)-Date.parse(y.invoiceDate))<=31*86400000;
      if(!identity && !note) continue;
      if((["taxable","cgst","sgst","igst","cess"] as const).some(k=>Math.abs(Math.round(x.tax[k]*100)-Math.round(y.tax[k]*100))>100)) continue;
      candidates.set(a,[...(candidates.get(a)??[]),b]);
      candidates.set(b,[...(candidates.get(b)??[]),a]);
    }
  }
  for(const [i,list] of candidates) if(list.length===1 && candidates.get(list[0])?.length===1) result.set(i,list[0]);
  // For a swap both cross-pairs must agree, and neither can have a competing candidate.
  const pairs = items.filter(i=>i.bucket==="valueDiff" && i.docType==="inv" && i.gstin &&
    i.books && i.g2b && !i.g2b.rcm && !i.flags.includes("rcm") && i.matchType!=="fuzzy");
  const unique = new Map<GstItem,GstItem>();
  for (const i of pairs) {
    const a=i.books!;
    if (!a.invoiceNo || !a.invoiceDate || !a.tax.taxable || !gst(a)) continue;
    const candidates = pairs.filter(j=>{
      const b=j.g2b!;
      return i.gstin===j.gstin && a.invoiceDate===b.invoiceDate &&
        Math.round(a.tax.taxable*100)===Math.round(b.tax.taxable*100) && Math.abs(gst(a)-gst(b))<=100 &&
        (["cgst","sgst","igst","cess"] as const).every(k=>Math.abs(Math.round(a.tax[k]*100)-Math.round(b.tax[k]*100))<=100);
    });
    if (candidates.length===1 && candidates[0]!==i && candidates[0].g2b?.invoiceNo) unique.set(i,candidates[0]);
  }
  for (const [i,j] of unique) if (unique.get(j)===i) result.set(i,j);
  return result;
}

export function needsReview(i:GstItem) {
  return ["check","timing","rcm"].includes(reviewQueue(i));
}

export function issueTypes(i:GstItem, possible:boolean|GstItem=false) {
  const types:string[]=[];
  if (i.bucket==="matched") return types;
  const a=i.books ?? i.g2b?.laterBooking ?? null, b=i.g2b ?? i.g2a;
  if (i.g2b?.skippedBooking || (typeof possible==="object" && possible.gstin!==i.gstin) ||
      (!!a && i.gstin?.length===14)) types.push("Check GSTIN");
  else if (possible && i.docType==="crn") types.push("Credit / debit notes");
  else if (possible || i.matchType==="fuzzy") types.push("Check invoice no.");
  if (a?.relatedNotes?.length) types.push("Credit / debit notes");
  if (i.bucket==="booksOnly" && a && !gst(a)) types.push("No GST recorded");
  if (i.bucket==="portalOnly" && !a && !possible && !i.g2b?.skippedBooking) types.push("No Tally link");
  if ((i.bucket==="booksOnly" && !possible) || i.bucket==="rule37A") types.push("Missing in GSTR-2B");
  if (i.g2a && !i.g2b) types.push("GSTR-2A only");
  if (uncertainBase(a)) types.push("Unverified taxable base");
  if (a && b) {
    if (a.invoiceDate && b.invoiceDate && a.invoiceDate!==b.invoiceDate) types.push("Date mismatch");
    if (a.period && b.period && a.period!==b.period) types.push("Different month");
    const unknown=uncertainBase(a);
    const limit=i.bucket==="valueDiff" && i.matchType!=="fuzzy" && !a.relatedNotes?.length ? 0 : 100;
    if ((["taxable","cgst","sgst","igst","cess"] as const).some(k=>
      !(unknown && k==="taxable") && Math.abs(Math.round(a.tax[k]*100)-Math.round(b.tax[k]*100))>limit))
      types.push("Amount mismatch");
  }
  if (i.bucket==="duplicate") types.push("Possible duplicate");
  if (i.docType==="crn" || i.docType==="dbn") types.push("Credit / debit notes");
  if (a?.rcm || b?.rcm || i.flags.includes("rcm")) types.push("Reverse charge");
  if (i.bucket==="ineligible") types.push("Check eligibility");
  if (i.bucket==="reopened") types.push("Changed since last run");
  if (i.bucket==="periodShift" && !types.includes("Different month")) types.push("Different month");
  return types.length ? [...new Set(types)] : ["Other checks"];
}

// Saved document amount before deductions. Never substitute a missing taxable base.
export function invoiceValue(i:GstItem) {
  const side=i.books ?? i.g2b?.laterBooking ?? i.g2b ?? i.g2a;
  return !side || uncertainBase(side) ? -1 : Math.abs(Math.round(side.tax.taxable*100)+gst(side));
}
