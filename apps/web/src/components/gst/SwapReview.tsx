"use client";
import {useState} from "react";
import {Check,ChevronLeft,ChevronRight,Copy} from "lucide-react";
import {fmtDate,type GstItem} from "@/lib/gst-client";
import {swapTax} from "./invoice-review";
import {btn,btnPrimary} from "./gst-ui";

const amount=(p:number)=>"₹"+(p/100).toLocaleString("en-IN",{minimumFractionDigits:2,maximumFractionDigits:2});
type Status=GstItem["previewSwap"];
const labels={confirmed:"Pairing confirmed",tally:"Flagged for Tally correction",supplier:"Awaiting supplier reply",separate:"Reviewing separately"};
export function SwapReview({cases,decide,open,preview}:{preview:boolean;cases:GstItem[][];decide:(rows:GstItem[],status:Status,source?:string)=>void;open:(key:string)=>void}){
  const [selected,setSelected]=useState("");
  const index=Math.max(0,cases.findIndex(c=>c[0].key===selected));
  const rows=cases[index];
  const pending=cases.filter(c=>!c[0].previewSwap);
  const status=rows[0].previewSwap;
  return <section className="text-[13px]">
    <div className="flex items-center justify-between gap-2">
      <h3 className="text-[15px] font-semibold">Check invoice numbers</h3>
      {cases.length>1&&<div className="flex items-center gap-1 text-xs text-stone-600">
        <button className="grid size-8 place-items-center rounded hover:bg-stone-100 disabled:opacity-30" aria-label="Previous case" disabled={!index} onClick={()=>setSelected(cases[index-1][0].key)}><ChevronLeft size={16}/></button>
        <span>Case {index+1} of {cases.length}</span>
        <button className="grid size-8 place-items-center rounded hover:bg-stone-100 disabled:opacity-30" aria-label="Next case" disabled={index===cases.length-1} onClick={()=>setSelected(cases[index+1][0].key)}><ChevronRight size={16}/></button>
      </div>}
    </div>
    <SwapCase key={rows[0].key+status} rows={rows} decide={(s,source)=>decide(rows,s,source)} open={open}/>
    {status&&pending.length>0&&<button className={btnPrimary+" mt-3"} onClick={()=>setSelected(pending[0][0].key)}>Next pending case <ChevronRight size={14}/></button>}
    <p className="mt-4 text-xs text-stone-500" role="status">{pending.length} pending · {preview?"Preview only. Reload to reset.":"Team review only. Tally and GST returns stay unchanged."}</p>
  </section>
}

function SwapCase({rows,decide,open}:{rows:GstItem[];decide:(status:Status,source?:string)=>void;open:(key:string)=>void}){
  const [mode,setMode]=useState<"idle"|"confirm"|"draft">("idle");
  const [copied,setCopied]=useState("");
  const status=rows[0].previewSwap;
  const lines=rows.map((i,k)=>({a:i.books!,b:rows[(k+1)%rows.length].g2b!,key:i.key}))
    .sort((x,y)=>x.a.invoiceDate.localeCompare(y.a.invoiceDate));
  const draft="Hello "+rows[0].books!.supplierName+", please confirm the invoice numbers for these purchases.\n\n"+lines.map(({a,b})=>fmtDate(a.invoiceDate)+" · Taxable "+amount(Math.round(a.tax.taxable*100))+" · Our records "+a.invoiceNo+" · GSTR-2B "+b.invoiceNo).join("\n")+"\n\nPlease share the original invoices so we can verify the numbers. Thank you.";
  const [answers,setAnswers]=useState<Record<string,string>>({});
  const all=(source:string)=>lines.every(l=>answers[l.key]===source);
  const complete=lines.every(l=>answers[l.key]);
  const consistent=all("Tally")||all("GSTR-2B");
  return <article className="mt-2">
    <p className="leading-5 text-stone-600">The same invoice number shows different amounts. When we compare by date and taxable value, only the numbers{lines.some(({a,b})=>swapTax(a)!==swapTax(b))?" and GST":""} differ.</p>
    <details className="mt-2 text-xs">
      <summary className="cursor-pointer font-medium text-emerald-800">Compare by invoice number</summary>
      <div className="mt-2 grid grid-cols-[.65fr_1fr_1fr] gap-2 bg-stone-50 p-2 text-right tabular-nums">
        <span className="text-left">No.</span><span>Tally taxable</span><span>2B taxable</span>
        {rows.map(({books:a,g2b:b,key})=><div key={key} className="contents">
          <span className="text-left break-all">{a!.invoiceNo}</span>
          {[a!,b!].map((v,i)=><span key={i}>{amount(Math.round(v.tax.taxable*100))}<small className="block text-stone-500">{fmtDate(v.invoiceDate)}</small></span>)}
        </div>)}
      </div>
    </details>
    {!status&&<p className="mt-5 font-semibold">Find each original bill by date and taxable value. Select its printed number.</p>}
    {lines.map(({a,b,key})=>{
      const delta=swapTax(b)-swapTax(a);
      return <fieldset key={key} className="mt-4 min-w-0 border-b border-stone-200 pb-4 tabular-nums">
        <legend className="mb-2 font-semibold">{fmtDate(a.invoiceDate)} · {amount(Math.round(a.tax.taxable*100))} taxable</legend>
        <div className="grid grid-cols-2 gap-2">
          {[a,b].map((v,i)=>{
            const source=i?"GSTR-2B":"Tally";
            return <label key={source} className={"flex min-w-0 items-center gap-2 rounded-lg border p-2.5 "+(answers[key]===source?"border-emerald-700 bg-emerald-50":"border-stone-200")+(status?"":" cursor-pointer hover:border-emerald-600")}>
              {!status&&<input type="radio" className="accent-emerald-700" name={key} checked={answers[key]===source} onChange={()=>{setMode("idle");setAnswers({...answers,[key]:source})}}/>}
              <span className="min-w-0 text-xs text-stone-600">{source}<strong className="block break-all text-base text-stone-900">{v.invoiceNo}</strong>GST {amount(swapTax(v))}</span>
            </label>
          })}
        </div>
        <div className="mt-2 flex flex-wrap justify-between gap-2 text-xs text-stone-600">
          <span>{delta?amount(Math.abs(delta))+" more GST in "+(delta>0?"GSTR-2B":"Tally"):"GST matches"}</span>
          {!status&&<label className="flex cursor-pointer items-center gap-1.5"><input type="radio" name={key} checked={answers[key]==="other"} onChange={()=>{setMode("idle");setAnswers({...answers,[key]:"other"})}}/>Neither number</label>}
        </div>
      </fieldset>
    })}
    <div className="mt-5">
      {status?<div className="flex flex-wrap items-center gap-3">
        <strong>{labels[status]}</strong><button className="text-xs text-emerald-800 underline" onClick={()=>decide(undefined)}>Reopen</button>
        {status==="separate"&&<div className="flex w-full flex-wrap gap-2">{rows.map(i=><button key={i.key} className={btn} onClick={()=>open(i.key)}>Review invoice {i.invoiceNo}</button>)}</div>}
      </div>:mode==="idle"?<>
        <p className="font-medium" aria-live="polite">{all("Tally")?"The original bills support Tally. Ask the supplier to check GSTR-2B.":all("GSTR-2B")?"The original bills support GSTR-2B. Check the invoice numbers in Tally.":complete||Object.values(answers).includes("other")?"These answers don’t support a swap. Review the bills separately.":"Missing the bills? Ask the supplier for copies."}</p>
        <div className="mt-3 flex flex-wrap gap-2">
          {consistent&&<button className={btnPrimary} onClick={()=>setMode("confirm")}>Review proposed links</button>}
          {all("GSTR-2B")&&<button className={btn} onClick={()=>decide("tally")}>Flag Tally correction</button>}
          <button className={btn} onClick={()=>setMode("draft")}>Ask supplier</button>
          <button className={btn} onClick={()=>decide("separate")}>Review separately</button>
        </div>
      </>:mode==="confirm"?<>
        <p>Save {lines.map(({a,b})=>"Tally "+a.invoiceNo+" to 2B "+b.invoiceNo).join(" and ")} in review notes? This marks the records reviewed without changing the underlying matches.</p>
        <div className="mt-3 flex flex-wrap gap-2"><button className={btnPrimary} onClick={()=>decide("confirmed",all("Tally")?"Tally":"GSTR-2B")}><Check size={14}/>Save review</button><button className={btn} onClick={()=>setMode("idle")}>Back</button></div>
      </>:<>
        <textarea readOnly aria-label="Supplier message" rows={7} value={draft} className="w-full rounded-lg border p-3 text-xs"/>
        <div className="flex flex-wrap gap-2"><button className={btn} onClick={()=>setMode("idle")}>Back</button>
          <button className={btn} onClick={async()=>{try{await navigator.clipboard.writeText(draft);setCopied("Copied")}catch{setCopied("Select and copy manually")}}}><Copy size={14}/>{copied||"Copy message"}</button>
          <button className={btnPrimary} onClick={()=>decide("supplier")}>Mark awaiting reply</button>
        </div>
      </>}
    </div>
  </article>
}



