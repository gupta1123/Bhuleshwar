"use client";
import {useState,useSyncExternalStore} from "react";
import {Bookmark,ChevronRight,NotebookPen} from "lucide-react";
import {periodLabel,fmtDate,inr,type GstItem,type GstSide} from "@/lib/gst-client";
import {reviewQueue,comparisonSides,uncertainBase,legacyDuplicate} from "./invoice-review";
import {inputCls} from "./gst-ui";
import "./investigation.css";

// In-memory drafts for the local snapshot only. Never write to team reviews.
type Entry={remark?:string;pin?:boolean;amounts?:Record<string,string>};
let drafts:Record<string,Entry>={};
const listeners=new Set<()=>void>();
function subscribe(fn:()=>void){listeners.add(fn);return ()=>{listeners.delete(fn)}}
export function useWork(){return useSyncExternalStore(subscribe,()=>drafts,()=>drafts)}
export function save(key:string,change:Entry){
 drafts={...drafts,[key]:{...drafts[key],...change}};
 listeners.forEach(fn=>fn());
}
const fields=["taxable","igst","cgst","sgst","cess","total"] as const;
const titles={taxable:"Taxable",igst:"IGST",cgst:"CGST",sgst:"SGST",cess:"Cess",total:"GST"};
function value(side:GstSide,k:typeof fields[number]){
 if(!side)return "—";
 if(k==="taxable"&&uncertainBase(side))return "Unverified";
 return side.tax[k]==null?"—":inr(side.tax[k]);
}
export function WorkRow({i,partner,hint,open,label,action,name,withCess,active}:{active:boolean;hint?:GstItem;i:GstItem;partner?:GstItem;open:()=>void;label:string;action:string;name:string;withCess:boolean}){
 const work=useWork()[i.key]||{};
 const [editing,setEditing]=useState(false);
 const remark=work.remark??i.decision?.note??"";
 const {books,portal}=comparisonSides(i,partner);
 const a=legacyDuplicate(i)?null:books;
 const canPin=active&&!["done","matched"].includes(reviewQueue(i));
 const columns=fields.filter(k=>k!=="total"&&(withCess||k!=="cess"));
 const type=i.docType==="crn"?(i.books?"Debit note":"Credit note"):i.docType==="dbn"?"Debit note":i.docType==="inv"?"Invoice":i.docType;
 const other=partner||hint;
 const booking=a?.raw?.voucherDate;
 const different=!!a?.period&&!!portal?.period&&a.period!==portal.period;
 const possible=other&&!i.decision?.pairedWith?other:null;
 const evidence=possible?"Possible "+(possible.books?"Tally":"2B")+" match":different?"Tally "+periodLabel(a!.period!)+" · "+(i.g2b?"2B ":"2A ")+periodLabel(portal!.period!):i.g2b?.skippedBooking?"Possible booking without GSTIN":i.books?.relatedNotes?.length?"Related note found":i.flags.includes("amended")?"Amended on portal":label;
 return <div className="work-line">
  <button type="button" className="work-open" onClick={open}>
    <span className="work-party"><b>{name}</b><small>{i.gstin}</small></span>
    <span className="work-doc"><b>{i.invoiceNo}</b><small>{type} · {fmtDate(i.invoiceDate)}</small>{booking&&booking!==i.invoiceDate&&<small>Booked {fmtDate(booking)}</small>}</span>
    <span className="work-figures">
     {[a,portal].map((v,n)=>v&&<span className="work-values" key={n}>
       <strong>{n?(i.g2b||partner?.g2b?"2B":"2A"):"Tally"}</strong>
       {columns.map(k=><span key={k} className={a&&portal&&value(a,k)!==value(portal,k)?"work-diff":v.tax[k]===0?"work-zero":""}><small>{titles[k]}</small>{value(v,k)}</span>)}
     </span>)}
    </span>
    <span className="work-reason"><b>{evidence}</b>
      {possible?<small className="work-ref">{possible.invoiceNo}</small>:action!==evidence&&<small>{action}</small>}
    </span>
    <ChevronRight size={15}/>
  </button>
  <div className="work-actions">
    {canPin&&<button type="button" title={work.pin?"Remove from shortlist":"Shortlist"} aria-label={"Shortlist "+i.invoiceNo} aria-pressed={!!work.pin} onClick={()=>save(i.key,{pin:!work.pin})}><Bookmark size={16} fill={work.pin?"currentColor":"none"}/></button>}
    <button type="button" title={remark?"Edit remark":"Add a remark"} aria-label={(remark?"Edit remark for ":"Add a remark for ")+i.invoiceNo} aria-expanded={editing} onClick={()=>setEditing(!editing)}><NotebookPen size={16}/></button>
  </div>
  {editing?<div className="work-note">
    <input autoFocus aria-label={"Remark for "+i.invoiceNo} maxLength={920} placeholder="Add a remark" value={remark} onChange={e=>save(i.key,{remark:e.target.value})} onKeyDown={e=>{if(e.key==="Enter"&&!e.nativeEvent.isComposing)setEditing(false)}}/>
    <button type="button" onClick={()=>setEditing(false)}>Done</button>
  </div>:remark?<button type="button" className="work-remark" onClick={()=>setEditing(true)}><NotebookPen size={13}/>{remark}</button>:null}
 </div>
}
export function OriginalCheck({i,partner,back}:{i:GstItem;partner?:GstItem;back:()=>void}){
 const w=useWork()[i.key]||{};
 const {books,portal}=comparisonSides(i,partner);
 if(!books||!portal||legacyDuplicate(i)||i.docType!=="inv")return null;
 const values=w.amounts||{};
 const keys=fields.filter(k=>k!=="total"&&(k==="taxable"||books.tax[k]||portal.tax[k]));
 const same=(k:typeof fields[number],s:GstSide)=>s&&value(s,k)!=="Unverified"&&Math.round(+values[k]*100)===Math.round(s.tax[k]*100);
 return <section className="text-xs">
  <button onClick={back} className="mb-4 text-emerald-800">‹ Back to review</button><h3 className="text-base font-semibold">Compare with original invoice</h3>
  <p className="my-3 text-stone-600">Enter the printed amounts for {books.invoiceNo}. Each row compares one figure.</p>
  <div className="original-grid"><span>Amount</span><span>Tally</span><span>{i.g2b||partner?.g2b?"GSTR-2B":"GSTR-2A"}</span><span>Original ₹</span></div>
  {keys.map(k=>{
    const x=values[k]?.trim(),valid=x&&/^\d+(\.\d{1,2})?$/.test(x);
    const a=same(k,books),b=same(k,portal);
    return <div key={k} className="border-t border-stone-100 py-1">
      <div className="original-grid"><b>{titles[k]}</b><span>{value(books,k)}</span><span>{value(portal,k)}</span>
      <input className="w-full rounded border p-2 text-right" aria-label={"Original "+titles[k]} inputMode="decimal" value={values[k]??""} placeholder="—" onChange={e=>save(i.key,{amounts:{...values,[k]:e.target.value.replaceAll(",","")}})}/></div>
      {x&&<p className={"text-right "+(valid&&(a||b)?"text-emerald-800":"text-amber-800")}>{!valid?"Enter an amount with up to two decimals":a&&b?"Matches both":a?"Matches Tally":b?"Matches portal":k==="taxable"&&uncertainBase(books)?"Portal differs · Tally unverified":"Differs from both"}</p>}
    </div>
  })}
 </section>
}
