"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, CheckCircle2, Ellipsis, Database, RefreshCw, Calculator } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { periodLabel } from "@/lib/gst-client";
import { btn, btnPrimary } from "./gst-ui";

export function financialYear(period: string) {
  return Number(period.slice(0,4)) - (Number(period.slice(5)) < 4 ? 1 : 0);
}

export function monthsOf(year: number) {
  return Array.from({length:12}, (_,i) => (year + Number(i >= 9)) + "-" + String((i+3)%12+1).padStart(2,"0"));
}

const fy = (y:number) => "FY " + y + "–" + String(y+1).slice(-2);

export type DataAction = "sources" | "refresh" | "recalculate";
type LoadedData = { timestamp: string; onAction: (action:DataAction)=>void };

function MonthOptions({data,canMark,reviewed,toggle,failed}:{
  data?:LoadedData; canMark:boolean; reviewed:boolean; toggle:()=>void; failed:boolean;
}) {
  const [open,setOpen] = useState(false);
  const options = [
    {id:"sources",label:"Data sources",Icon:Database},
    {id:"refresh",label:"Refresh from Tally",Icon:RefreshCw},
    {id:"recalculate",label:"Recalculate",Icon:Calculator},
  ] as const;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button className={btn+" !px-2"} aria-label="Data options"><Ellipsis size={17}/></button>
      </PopoverTrigger>
      <PopoverContent align="end" collisionPadding={12} aria-label="Data options" className="w-[min(16rem,calc(100vw-2rem))] rounded-xl border-stone-200 bg-white p-1.5 text-stone-800">
        {data && <>
          <div className="mb-1 border-b border-stone-200 px-2.5 py-2 text-xs text-stone-600">
            {data.timestamp ? "Imported "+data.timestamp : "Data loaded"}
          </div>
          {options.map(({id,label,Icon})=><button key={id} className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] hover:bg-stone-100 focus-visible:bg-stone-100"
            onClick={()=>{setOpen(false);data.onAction(id);}}><Icon className="text-stone-500" size={15}/>{label}
              {id==="recalculate" && <span className="ml-auto text-xs text-stone-500">0 GST calls</span>}</button>)}
        </>}
        {canMark && <div className={data ? "border-t border-stone-200 pt-1" : ""}>
          <button disabled={failed} aria-pressed={reviewed} className="flex w-full items-start gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] hover:bg-stone-100 disabled:opacity-60"
            onClick={()=>{toggle();setOpen(false);}}>
            <CheckCircle2 size={15} className={reviewed?"mt-0.5 text-emerald-700":"mt-0.5 text-stone-500"}/>
            <span>{reviewed ? "Undo external review" : "Mark reviewed externally"}
            <span className="block text-xs text-stone-600">{failed ? "Browser storage unavailable" : "This browser only"}</span></span>
          </button>
        </div>}
      </PopoverContent>
    </Popover>
  );
}

export function MonthBar({period,periods,available,apply,years,status,select,action,update,loadedData,busy,storageKey,canMark}:{
  periods:string[]; available:string[]; apply:(months:string[])=>void;
  period:string; years:number[]; status:(p:string)=>string; select:(p:string)=>void;
  action?: { label:string; onClick:()=>void };
  update?:()=>void; loadedData?:LoadedData; busy:boolean; storageKey:string; canMark:boolean;
}) {
  const [open,setOpen] = useState(false);
  const [multi,setMulti]=useState(false);
  const [draft,setDraft]=useState<string[]>([]);
  const grouped=periods.length>1;
  const first=periods[0], last=periods[periods.length-1];
  const [year,setYear] = useState(financialYear(period));
  const [marked,setMarked] = useState<string[]>([]);
  const [failed,setFailed] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(()=>{
    try {
      const values = JSON.parse(localStorage.getItem(storageKey) ?? "[]");
      setMarked(Array.isArray(values) ? values : []);
    } catch { setFailed(true); }
  },[storageKey]);
  useEffect(()=>{
    if (!open) return;
    function outside(e:MouseEvent) { if (!root.current?.contains(e.target as Node)) setOpen(false); }
    function escape(e:KeyboardEvent) { if(e.key==="Escape"){setOpen(false);trigger.current?.focus();} }
    document.addEventListener("mousedown",outside);
    document.addEventListener("keydown",escape);
    return ()=>{document.removeEventListener("mousedown",outside);document.removeEventListener("keydown",escape);};
  },[open]);
  const sequence = years.flatMap(monthsOf);
  const index = sequence.indexOf(first);
  const end=sequence.indexOf(last);
  const continuous=end-index===periods.length-1;
  const label=!grouped?periodLabel(period):!continuous?periods.length+" months":
    (first.slice(0,4)===last.slice(0,4)?periodLabel(first).split(" ")[0]:periodLabel(first))+" – "+periodLabel(last);
  const yearMonths=monthsOf(year);
  const eligible=yearMonths.filter(m=>available.includes(m));
  const finish=(months:string[])=>{apply([...months].sort());setOpen(false);trigger.current?.focus();};
  const reviewed = marked.includes(period);
  function toggle() {
    const next = reviewed ? marked.filter(p=>p!==period) : [...marked,period];
    try { localStorage.setItem(storageKey,JSON.stringify(next)); setMarked(next); }
    catch { setFailed(true); }
  }
  const arrow = "grid size-9 place-items-center rounded-md hover:bg-stone-100 disabled:opacity-30";
  return <div className="flex flex-wrap items-center justify-between gap-3 text-[13px]">
    <div className="contents sm:flex sm:flex-wrap sm:items-center sm:gap-x-4 sm:gap-y-2">
      <div className="relative flex shrink-0 items-center max-sm:w-full max-sm:justify-between rounded-lg border border-stone-300 bg-white p-0.5" ref={root}>
        {!grouped && <button className={arrow} aria-label="Previous month" disabled={busy || index<=0} onClick={()=>{setOpen(false);select(sequence[index-1]);}}><ChevronLeft size={17}/></button>}
        <button ref={trigger} className="flex h-9 flex-1 justify-center whitespace-nowrap items-center gap-2 px-2 font-semibold hover:bg-stone-50" disabled={busy} aria-expanded={open}
          onClick={()=>{setDraft(periods);setMulti(grouped);setYear(financialYear(period));setOpen(!open);}}>
          {label} <span className="border-l pl-2 text-xs font-normal text-stone-600">{fy(financialYear(period))}</span><ChevronDown size={14}/>
        </button>
        {!grouped && <button className={arrow} aria-label="Next month" disabled={busy || index===sequence.length-1} onClick={()=>{setOpen(false);select(sequence[index+1]);}}><ChevronRight size={17}/></button>}
        {open && <div className="absolute left-0 top-full z-30 mt-2 max-h-[65vh] w-[min(25rem,calc(100vw-2.5rem))] overflow-auto rounded-xl border border-stone-200 bg-white p-3 shadow-xl">
          <div className="mb-3 flex items-center justify-between">
            <div className="inline-flex rounded-lg bg-stone-100 p-1 text-xs">{[false,true].map(mode=>
              <button key={String(mode)} aria-pressed={multi===mode} className="rounded-md px-2.5 py-1.5 font-medium aria-pressed:bg-white aria-pressed:shadow-sm"
                onClick={()=>setMulti(mode)}>{mode?"Multiple":"Single"}</button>)}</div>
            <select className="rounded-md border bg-white p-1.5" aria-label="Financial year" value={year} onChange={e=>{setYear(Number(e.target.value));setDraft([]);}}>
              {years.map(y=><option key={y} value={y}>{fy(y)}</option>)}
            </select>
          </div>
          {multi && <div className="mb-3 flex gap-1.5">
            {["All FY","Q1","Q2","Q3","Q4"].map((text,n)=>{
              const months=n?yearMonths.slice((n-1)*3,n*3):yearMonths;
              const saved=months.filter(m=>eligible.includes(m));
              return <button key={text} disabled={!saved.length} className="flex-1 whitespace-nowrap rounded-md border border-stone-200 px-1 py-1.5 text-xs hover:bg-stone-50 disabled:opacity-35"
                title={saved.length+" of "+months.length+" months available"} onClick={()=>setDraft(saved)}>{text}{!!saved.length && saved.length<months.length && <span className="block text-[10px] text-stone-600">{saved.length}/{months.length}</span>}</button>;
            })}
          </div>}
          <div className="grid grid-cols-3 gap-1.5">{yearMonths.map(p=>{
            const chosen=multi?draft.includes(p):!grouped && period===p;
            const state = status(p);
            return <button key={p} disabled={multi&&!eligible.includes(p)} aria-pressed={chosen} className={"rounded-lg border py-2 enabled:hover:border-emerald-700 disabled:opacity-40 "+(chosen?"border-emerald-700 bg-emerald-50":"border-stone-200")}
              onClick={()=>multi?setDraft(chosen?draft.filter(m=>m!==p):[...draft,p].sort()):finish([p])}>
              <strong>{multi&&chosen?"✓ ":""}{periodLabel(p).split(" ")[0]}</strong>
              <span className={"block text-[11px] "+(state==="Needs review"?"text-amber-800":"text-stone-600")}>{state}</span>
              {marked.includes(p) && <span className="block text-[11px] text-emerald-800">Reviewed externally</span>}
            </button>;
          })}</div>
          {multi ? <div className="mt-3 flex items-center justify-between gap-2 border-t pt-3">
            <div className="text-xs text-stone-600"><strong className="text-stone-900">{draft.length} selected · {eligible.length} available</strong>
              <p className="mt-1">Saved results from one run.</p></div>
            <button className={btnPrimary} disabled={!draft.length} onClick={()=>finish(draft)}>Apply</button>
          </div> : <p className="mt-3 text-xs text-stone-600">Switching months uses saved data only.</p>}
        </div>}
      </div>
      <div aria-live="polite" className="flex flex-wrap items-center gap-2 text-xs">
        {grouped ? <span className="font-medium text-emerald-800">{continuous?periods.length+" months":periods.map(m=>periodLabel(m).split(" ")[0]).join(", ")}</span> : <span className={"rounded-md px-2 py-1 font-medium "+(status(period)==="Needs review" ? "bg-amber-100/70 text-amber-900" : "bg-stone-200/60 text-stone-700")}>{status(period)}</span>}
        {!grouped && reviewed && <span className="text-emerald-800">Reviewed externally</span>}
        {failed && <span>Browser storage unavailable</span>}
      </div>
    </div>
    <div className="flex flex-wrap items-center gap-2">
      {!busy && (loadedData || canMark) && <MonthOptions key={period} data={loadedData} canMark={canMark} reviewed={reviewed} toggle={toggle} failed={failed}/>}
      {update && <button className={btn} onClick={update}>Complete import</button>}
      {action && <button className={btnPrimary} onClick={action.onClick}>{action.label}</button>}
    </div>
  </div>;
}
