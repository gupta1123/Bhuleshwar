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
    {id:"sources",label:"View data sources",Icon:Database},
    {id:"refresh",label:"Refresh from Tally",Icon:RefreshCw},
    {id:"recalculate",label:"Recalculate",Icon:Calculator},
  ] as const;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button className={btn+" !px-2"} aria-label="Data options"><Ellipsis size={17}/></button>
      </PopoverTrigger>
      <PopoverContent align="end" collisionPadding={12} aria-label="Data options" className="w-[min(17rem,calc(100vw-2rem))] rounded-xl border-stone-200 bg-white p-1.5 text-stone-800">
        {data && <>
          <div className="mb-1 border-b border-stone-200 px-3 py-2 text-xs text-stone-600">
            <span className="flex items-center gap-1 font-medium text-[#15614f]"><CheckCircle2 size={14}/>Data loaded</span>
            {data.timestamp && <p className="mt-1">Last import · {data.timestamp}</p>}
          </div>
          {options.map(({id,label,Icon})=><button key={id} className="flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-left text-[13px] hover:bg-stone-100 focus-visible:bg-stone-100"
            onClick={()=>{setOpen(false);data.onAction(id);}}><Icon size={15}/>{label}</button>)}
          <p className="px-3 pb-2 text-xs text-stone-600">No GST calls</p>
        </>}
        {canMark && <div className={data ? "border-t border-stone-200 pt-1" : ""}>
          <button disabled={failed} className="w-full rounded-lg px-3 py-2 text-left text-[13px] hover:bg-stone-100 disabled:opacity-60"
            onClick={()=>{toggle();setOpen(false);}}>
            {reviewed ? "Undo external review" : "Mark reviewed externally"}
            <span className="block text-xs text-stone-600">{failed ? "Browser storage unavailable" : "This browser only"}</span>
          </button>
        </div>}
      </PopoverContent>
    </Popover>
  );
}

export function MonthBar({period,years,status,select,action,update,loadedData,busy,storageKey,canMark}:{
  period:string; years:number[]; status:(p:string)=>string; select:(p:string)=>void;
  action?: { label:string; onClick:()=>void };
  update?:()=>void; loadedData?:LoadedData; busy:boolean; storageKey:string; canMark:boolean;
}) {
  const [open,setOpen] = useState(false);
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
  const index = sequence.indexOf(period);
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
        <button className={arrow} aria-label="Previous month" disabled={busy || index<=0} onClick={()=>{setOpen(false);select(sequence[index-1]);}}><ChevronLeft size={17}/></button>
        <button ref={trigger} className="flex h-9 whitespace-nowrap items-center gap-2 px-2 font-semibold hover:bg-stone-50" disabled={busy} aria-expanded={open}
          onClick={()=>{setYear(financialYear(period));setOpen(!open);}}>
          {periodLabel(period)} <span className="border-l pl-2 text-xs font-normal text-stone-600">{fy(financialYear(period))}</span><ChevronDown size={14}/>
        </button>
        <button className={arrow} aria-label="Next month" disabled={busy || index===sequence.length-1} onClick={()=>{setOpen(false);select(sequence[index+1]);}}><ChevronRight size={17}/></button>
        {open && <div className="absolute left-0 top-full z-30 mt-2 max-h-[65vh] w-[min(25rem,calc(100vw-2.5rem))] overflow-auto rounded-xl border border-stone-200 bg-white p-3 shadow-xl">
          <div className="mb-3 flex items-center justify-between">
            <b>Choose month</b>
            <select className="rounded-md border bg-white p-1.5" aria-label="Financial year" value={year} onChange={e=>setYear(Number(e.target.value))}>
              {years.map(y=><option key={y} value={y}>{fy(y)}</option>)}
            </select>
          </div>
          <div className="grid grid-cols-3 gap-1.5">{monthsOf(year).map(p=>{
            const state = status(p);
            return <button key={p} aria-pressed={p===period} className={"rounded-lg border py-2 hover:border-emerald-700 "+(p===period?"border-emerald-700 bg-emerald-50":"border-stone-200")}
              onClick={()=>{select(p);setOpen(false);trigger.current?.focus();}}>
              <strong>{periodLabel(p).split(" ")[0]}</strong>
              <span className={"block text-[11px] "+(state==="Needs review"?"text-amber-800":"text-stone-600")}>{state}</span>
              {marked.includes(p) && <span className="block text-[11px] text-emerald-800">Reviewed externally</span>}
            </button>;
          })}</div>
          <p className="mt-3 text-xs text-stone-600">Switching months uses saved data only.</p>
        </div>}
      </div>
      <div aria-live="polite" className="flex flex-wrap items-center gap-2 text-xs">
        <span className={"rounded-md px-2 py-1 font-medium "+(status(period)==="Needs review" ? "bg-amber-100/70 text-amber-900" : "bg-stone-200/60 text-stone-700")}>{status(period)}</span>
        {reviewed && <span className="text-emerald-800">Reviewed externally</span>}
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
