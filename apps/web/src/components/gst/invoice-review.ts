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
  if (!side || side.baseEvidence) return false;
  const raw = side.raw;
  if (raw?.taxableValueVerified===false || raw?.baseReview) return true;
  // Legacy imports could omit non-GST purchases and report all monetary fields as zero.
  return side.tax.taxable===0 && (gst(side)!==0 ||
    (raw?.taxableValueVerified!==true && (raw?.grandTotal===0 || !!raw?.partyAmount)));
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
  const result = new Map<GstItem,GstItem>();
  // Never merge notes or differing GSTINs. Offer only mutually unique leads.
  const open=items.filter(i=> !i.flags.includes("rcm") &&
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
      // Use the same per-head tolerance as the review. This is a lead only.
      const invoice=a.docType==="inv" && a.gstin && a.gstin===b.gstin &&
        x.invoiceDate===y.invoiceDate && x.invoiceNo!==y.invoiceNo &&
        x.tax.taxable && y.tax.taxable && gst(y) && !uncertainBase(x);
      if(!identity && !note && !invoice) continue;
      if((["taxable","cgst","sgst","igst","cess"] as const).some(k=>exceedsTolerance(a,x.tax[k],y.tax[k]))) continue;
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
        Math.round(a.tax.taxable*100)===Math.round(b.tax.taxable*100) && !exceedsTolerance(i,gst(a)/100,gst(b)/100) &&
        (["cgst","sgst","igst","cess"] as const).every(k=>!exceedsTolerance(i,a.tax[k],b.tax[k]));
    });
    if (candidates.length===1 && candidates[0]!==i && candidates[0].g2b?.invoiceNo) unique.set(i,candidates[0]);
  }
  for (const [i,j] of unique) if (unique.get(j)===i) result.set(i,j);
  return result;
}

export function needsReview(i:GstItem) {
  return ["check","timing","rcm"].includes(reviewQueue(i));
}

// A supplier can appear in both the booking and reporting months.
// Only the assigned month owns a review action.
export function supplierActions(items:GstItem[], periods:string[]) {
  return items.filter(i=>periods.includes(i.period) && needsReview(i));
}

export function exceedsTolerance(item:GstItem, a:number, b:number) {
  const {amount,percent}=item.tolerance ?? {amount:1,percent:0};
  const gap=Math.abs(Math.round(a*100)-Math.round(b*100));
  return gap>Math.max(amount*100, Math.max(Math.abs(a),Math.abs(b))*percent);
}

export function issueTypes(i:GstItem, possible:boolean|GstItem=false) {
  const types:string[]=[];
  if (i.bucket==="matched") return types;
  const a=i.books ?? i.g2b?.laterBooking ?? null, b=i.g2b ?? i.g2a;
  if (i.g2b?.skippedBooking || (typeof possible==="object" && possible.gstin!==i.gstin) ||
      (!!a && i.gstin?.length===14)) types.push("Check GSTIN");
  else if (possible && i.docType==="crn") types.push("Credit / debit notes");
  else if (possible || i.matchType==="fuzzy") types.push("Check invoice no.");
  if (possible && i.bucket==="valueDiff") types.push("Possible swap");
  if (a?.relatedNotes?.length) types.push("Credit / debit notes");
  if (i.bucket==="booksOnly" && a && !gst(a)) types.push("No GST recorded");
  if (i.bucket==="portalOnly" && !a && !possible && !i.g2b?.skippedBooking) types.push("No Tally link");
  if ((i.bucket==="booksOnly" && !possible && !!gst(a)) || i.bucket==="rule37A") types.push("Missing in GSTR-2B");
  if (i.g2a && !i.g2b) types.push("GSTR-2A only");
  if (uncertainBase(a)) types.push("Unverified taxable base");
  if (a && b) {
    if (a.invoiceDate && b.invoiceDate && a.invoiceDate!==b.invoiceDate) types.push("Date mismatch");
    if (a.period && b.period && a.period!==b.period) types.push("Different month");
    const unknown=uncertainBase(a);
    if ((["taxable","cgst","sgst","igst","cess"] as const).some(k=>
      !(unknown && k==="taxable") && exceedsTolerance(i,a.tax[k],b.tax[k])))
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


export function portalRates(side: GstSide) {
  const lines = (side?.raw as {itms?:unknown} | undefined)?.itms;
  if (!Array.isArray(lines)) return [];
  return lines.flatMap(line=>{
    const d=line?.itm_det;
    return Number.isFinite(d?.rt) && Number.isFinite(d?.txval)
      ? [{rate:Number(d.rt),base:Number(d.txval)}] : [];
  });
}

export function rateSource(item:GstItem) {
  if (portalRates(item.g2b).length) return {name:"GSTR-2B",side:item.g2b};
  return {name:"GSTR-2A",side:item.g2a};
}

export function rateConflict(side:GstSide, lines:{ledger:string}[]) {
  const rates=portalRates(side);
  if (rates.length!==1 || rates[0].rate<=0) return false;
  return lines.some(({ledger})=>{
    const m=ledger.match(/\binput\s+(cgst|sgst|igst)\s*[-:]?\s*@?\s*(\d+(?:\.\d+)?)\s*%/i);
    return !!m && Number(m[2])*(m[1].toLowerCase()==="igst"?1:2)!==rates[0].rate;
  });
}
