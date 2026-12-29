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
  if (i.bucket==="periodShift") {
    const other=i.books || i.g2b?.laterBooking;
    if(other && issueTypes(i).some(t=>t!=="Different month")) return "check";
    return "timing";
  }
  if (i.bucket==="portalOnly" && (i.g2b ?? i.g2a)?.rcm) return "rcm";
  return "check";
}

export function extra2A(a:GstSide,b:GstSide) {
  return !!a && (!b || a.invoiceNo!==b.invoiceNo || a.invoiceDate!==b.invoiceDate ||
    a.period!==b.period || !!a.rcm!==!!b.rcm ||
    (["taxable","cgst","sgst","igst","cess"] as const).some(k=>Math.round(a.tax[k]*100)!==Math.round(b.tax[k]*100)));
}
export function comparisonSides(i:GstItem,partner?:GstItem) {
  return {books:i.books ?? i.g2b?.laterBooking ?? partner?.books ?? null,
    portal:i.g2b ?? partner?.g2b ?? i.g2a ?? null};
}
export function legacyDuplicate(i:GstItem) {
  return i.bucket==="duplicate" && !i.books?.duplicateBookings?.length;
}

// Paise, for ordering only. A one-sided document has no measured difference.
export function gstMagnitude(i: GstItem, sort: string, copies = 1,partner?:GstItem) {
  const {books,portal}=comparisonSides(i,partner);
  if(legacyDuplicate(i) && sort!=="portal") return -1;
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
export function invoiceValue(i:GstItem,partner?:GstItem) {
  if(legacyDuplicate(i)) return -1;
  const {books,portal}=comparisonSides(i,partner);
  const side=books ?? portal;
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

// Group only reciprocal, server-validated notes. Keep the source rows unchanged.
export function reviewPairs(items:GstItem[]) {
  const byKey=new Map(items.map(i=>[i.key,i]));
  const pairs=new Map<GstItem,GstItem>();
  for(const a of items) {
    const b=a.pairKey && byKey.get(a.pairKey);
    if(!b || a===b || b.pairKey!==a.key || !a.books || !b.g2b || a.period!==b.period ||
        a.gstin!==b.gstin || a.docType!==b.docType || !["inv","crn"].includes(a.docType)) continue;
    if(![a,b].every(i=>!i.decision || i.decision.decision==="reopen") &&
       !(a.decision?.pairedWith===b.key && b.decision?.pairedWith===a.key)) continue;
    pairs.set(a,b);
    pairs.set(b,a);
  }
  return pairs;
}

// A timing-only summary must never hide an independent exception.
export function timingOnly(i:GstItem) {
  const b=i.g2b, a=i.books ?? b?.laterBooking;
  if(i.bucket!=="periodShift" || i.docType!=="inv" || i.matchType!=="exact" ||
    !a?.period || !b?.period || a.period===b.period || !a.invoiceDate ||
    a.invoiceDate!==b.invoiceDate || !a.invoiceNo || a.invoiceNo!==b.invoiceNo ||
    !i.gstin || i.flags.length || b.itcAvailable!=="Y" || b.skippedBooking ||
    a.relatedNotes?.length || b.relatedNotes?.length || uncertainBase(a)) return false;
  if(extra2A(i.g2a,b)) return false;
  return issueTypes(i).every(type=>type==="Different month");
}

export function invoiceComparison(i:GstItem, partner?:GstItem) {
  const a=i.books ?? partner?.books, b=i.g2b ?? partner?.g2b;
  if(i.docType!=="inv" || (!partner && (i.matchType!=="fuzzy" || i.bucket!=="valueDiff")) ||
    !a || !b || i.flags.some(f=>f!=="fuzzy") || !i.gstin || !a.invoiceNo || !b.invoiceNo ||
    a.invoiceNo===b.invoiceNo || !a.invoiceDate || a.invoiceDate!==b.invoiceDate ||
    a.period!==b.period || a.rcm || b.rcm || b.skippedBooking || a.relatedNotes?.length ||
    uncertainBase(a) || !a.tax.taxable || a.tax.taxable!==b.tax.taxable ||
    (["cgst","sgst","igst","cess"] as const).some(k=>exceedsTolerance(i,a.tax[k],b.tax[k]))) return;
  return {a,b};
}

// Preserve separators and leading zeroes. Highlight both positions of a transposition.
export function referenceDiff(a:string,b:string) {
  let start=0,end=0;
  while(start<a.length && a[start]===b[start]) start++;
  while(end<Math.min(a.length,b.length)-start && a[a.length-end-1]===b[b.length-end-1]) end++;
  const x=a.slice(start,a.length-end), y=b.slice(start,b.length-end);
  const longer=a.length>b.length?a:b, shorter=a.length>b.length?b:a;
  let title="Invoice numbers differ";
  if(shorter && longer.endsWith(shorter) && /[-/ ]$/.test(longer.slice(0,-shorter.length))) {
    title=longer===a?"Prefix missing in GSTR-2B":"Prefix missing in Tally";
    start=0; end=shorter.length;
  } else if((!x || !y) && /^0+$/.test(x+y) && !/\d/.test(a[start-1]??"") && /\d/.test(a[a.length-end]??"")) title="Extra leading zero";
  else if(/^\d$/.test(x) && /^\d$/.test(y)) title="One digit differs";
  else if(/^\d{2}$/.test(x) && x===y[1]+y[0] && y.length===2) title="Possible digit swap";
  // Keep shared digits unmarked when a zero and a separator both changed.
  let shared="";
  if(title==="Invoice numbers differ" && x.length<=128 && y.length<=128)
    for(let i=0;i<x.length;i++) for(let j=i+shared.length+1;j<=x.length;j++){
      const part=x.slice(i,j);
      if(!y.includes(part)) break;
      shared=part;
    }
  const parts=(v:string)=>{
    const middle=v.slice(start,v.length-end);
    const at=middle.indexOf(shared);
    const changes=shared.length>1 ? [middle.slice(0,at),shared,middle.slice(at+shared.length)] : [middle];
    return [v.slice(0,start),...changes,v.slice(v.length-end)];
  };
  return {title,left:parts(a),right:parts(b)};
}

export const reviewCategories = [
  ["check","Discrepancies & missing records"],
  ["rcm","Reverse charge"],
  ["timing","Different reporting months"],
] as const;

export function recordCounts(items:GstItem[]) {
  const counts={matched:0,done:0,hold:0,check:0,rcm:0,timing:0};
  for(const item of items) counts[reviewQueue(item)]++;
  return {...counts,all:items.length,needs:counts.check+counts.rcm+counts.timing};
}

// Build the menu from the status scope before applying search or an issue.
// Overview and Summary shortcuts select these same options.
export function issueMenu(scope:GstItem[], issues:Map<GstItem,string[]>, needs:boolean,
  matches:(item:GstItem,id:string)=>boolean) {
  const categories: [string,string][] = needs ? reviewCategories.map(([id,label])=>[id,label]) : [];
  const shortcuts:[string,string][]=[
    ["g:chase","Unlinked Tally records"],["cross","Cross-month links"],["double","Possible doubled taxable value"],
  ];
  const present=([id]:[string,string])=>scope.some(i=>matches(i,id));
  const labels=Array.from(new Set(scope.flatMap(i=>issues.get(i)??[]))).sort();
  const details:[string,string][]=[];
  for(const label of labels) {
    const id="status:"+label;
    const category=label==="Reverse charge"?"rcm":label==="Different month"?"timing":null;
    if(needs && category && scope.every(i=>matches(i,category)===matches(i,id))) continue;
    details.push([id,needs && category ? label+" (all flags)" : label]);
  }
  return [
    {label:"Review categories",options:categories.filter(present)},
    {label:"Issue types",options:details},
    {label:"Additional checks",options:shortcuts.filter(present)},
  ].filter(g=>g.options.length);
}

// One primary reason per displayed row. The issue menu can still show overlapping flags.
export function summaryDetail(i:GstItem, flags:string[], partner?:GstItem) {
  const {books,portal}=comparisonSides(i,partner);
  const source=i.g2b || partner?.g2b ? "GSTR-2B" : portal ? "GSTR-2A" : "";
  const queue=reviewQueue(i);
  const note=i.docType==="crn" || i.docType==="dbn";
  let label=flags.find(t=>t!=="Different month") || "Other records";
  if(queue==="timing") {
    label=books?.period && portal?.period && books.period!==portal.period
      ? (books.period<portal.period ? "Booked earlier in Tally" : "Booked later in Tally") : "Different month";
  } else if(queue==="rcm") label="Reverse charge";
  else if(note) label=portal ? (i.docType==="crn" ? "Supplier credit notes" : "Supplier debit notes")
    : (i.docType==="crn" ? "Tally debit notes" : "Tally credit notes");
  else if(source==="GSTR-2A") label="GSTR-2A only";
  else if(flags.includes("Possible swap")) label="Possible swap";
  else if(flags.includes("Credit / debit notes")) label="Invoices with notes";
  else if(queue==="matched") label="Matched invoices";
  if(partner && !note) label="Possible invoice pairs";
  const compare=!!books && !!portal && !partner && !note && queue!=="rcm" && queue!=="timing" && source==="GSTR-2B";
  const metric=compare ? "Absolute GST difference" : portal ? source+" GST" : "Tally GST";
  const value=gstMagnitude(i,compare ? "gap" : portal ? "portal" : "tally",1,partner);
  return {label,metric,value};
}

// A timing link alone never clears a review decision.
// Only for groups already checked by timingOnly. Include adjacent Tally bookings.
export function timingSummary(rows:GstItem[],periods:string[]){
  const index=(period:string)=>Number(period.slice(0,4))*12+Number(period.slice(5));
  let outside=0;
  const offsets=rows.map(i=>{
    const booked=(i.books??i.g2b?.laterBooking)?.period,reported=i.g2b?.period;
    if(!booked||!reported)return 0;
    if(!periods.includes(booked)||!periods.includes(reported))outside++;
    return index(booked)-index(reported);
  });
  const offset=offsets[0];
  const distance=Math.abs(offset);
  const pattern=offset && offsets.every(n=>n===offset)
    ? "Booked in Tally "+(distance===1?"one month":distance+" months")+(offset>0?" after":" before")+" the GSTR-2B month."
    : "Tally and GSTR-2B show different months.";
  return pattern+(outside?" "+outside+" outside the selected range.":"");
}

export function timingRange(item:GstItem, periods:string[]) {
  const booked=(item.books ?? item.g2b?.laterBooking)?.period;
  const reported=item.g2b?.period;
  if(!booked || !reported || !timingOnly(item)) return "Check details";
  return periods.includes(booked) && periods.includes(reported) ? "Both months selected" : "One month outside selection";
}


const heads=["cgst","sgst","igst","cess"] as const;
const paise=(n:number)=>Math.round(n*100);
export const swapTax=(s:NonNullable<GstSide>)=>heads.reduce((v,k)=>v+paise(s.tax[k]),0);
const ref=(s:string)=>s.trim().toUpperCase().replace(/^0+(?=\d+$)/,"");
function fits(i:GstItem,j:GstItem){
  const a=i.books!,b=j.g2b!;
  if(!a.invoiceDate||a.invoiceDate!==b.invoiceDate||!(a.tax.taxable>0)||paise(a.tax.taxable)!==paise(b.tax.taxable))return false;
  const tolerance=Math.min(100,paise(i.tolerance?.amount??1));
  return Math.abs(swapTax(a)-swapTax(b))<=tolerance&&heads.every(k=>{
    const x=paise(a.tax[k]),y=paise(b.tax[k]);
    return x===y||x===Math.round(y/100)*100;
  });
}

// Only propose closed, unambiguous cycles. Each source record is used once.
export function invoiceSwaps(items:GstItem[]){
  const groups=new Map<string,GstItem[]>();
  for(const i of items){
    const a=i.books,b=i.g2b;
    if(i.bucket!=="valueDiff"||i.matchType!=="exact"||i.docType!=="inv"||!a||!b||
       !i.gstin||!i.period||a.period!==i.period||b.period!==i.period||!a.invoiceNo||ref(a.invoiceNo)!==ref(b.invoiceNo)||
       i.flags.length||i.pairKey||a.rcm||b.rcm||b.itcAvailable!=="Y"||a.relatedNotes?.length||b.relatedNotes?.length||
       a.duplicateBookings?.length||uncertainBase(a)||extra2A(i.g2a,b)||paise(a.tax.taxable)===paise(b.tax.taxable))continue;
    const k=i.gstin+"|"+i.period;
    if(!groups.has(k))groups.set(k,[]);
    groups.get(k)!.push(i);
  }
  const result:GstItem[][]=[];
  for(const rows of groups.values()){
    const next=new Map<GstItem,GstItem>(),counts=new Map<GstItem,number>();
    for(const i of rows){
      const targets=rows.filter(j=>i!==j&&fits(i,j));
      for(const t of targets)counts.set(t,(counts.get(t)??0)+1);
      if(targets.length===1)next.set(i,targets[0]);
    }
    const seen=new Set<GstItem>();
    for(const start of rows){
      let i:GstItem|undefined=start;
      const chain:GstItem[]=[];
      while(i&&!seen.has(i)&&counts.get(i)===1){
        seen.add(i);chain.push(i);i=next.get(i);
      }
      if(i!==start||chain.length<2||new Set(chain.map(x=>ref(x.books!.invoiceNo))).size!==chain.length)continue;
      if(chain.some(x=>x.decision&&x.decision.decision!=="reopen"&&!x.previewSwap))continue;
      if(chain.some(x=>x.previewSwap!==start.previewSwap))continue;
      result.push(chain);
    }
  }
  return result;
}
