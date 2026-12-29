import { useState } from "react";
import { ArrowRight, ChevronDown } from "lucide-react";
import { fmtDate, periodLabel, type GstItem, type GstRun } from "@/lib/gst-client";
import { documentTax, type sourceFigures } from "./gst-figures";
import { Drawer, inputCls } from "./gst-ui";

type Figures = ReturnType<typeof sourceFigures>;
type Selection = { title: string; source: "books" | "g2b"; rows: GstItem[] };
const rupees = (n: number) => (n/100).toLocaleString("en-IN", {style:"currency",currency:"INR"});
const link = "inline-flex items-center gap-1 text-left font-medium text-[#15614f] hover:underline";
const row = "flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 py-1.5";

function Records({selection, close}: {selection: Selection; close:()=>void}) {
  const [query,setQuery] = useState("");
  const {source,rows,title} = selection;
  const q = query.trim().toLowerCase();
  const visible = rows.filter(i => {
    const s = i[source]!;
    return [i.gstin,s.supplierName,s.invoiceNo,s.voucherNumber].some(value => value?.toLowerCase().includes(q));
  });
  return <Drawer open onClose={close} title={title} subtitle="Saved reconciliation records">
    <input className={inputCls+" w-full"} aria-label="Search source records" placeholder="Supplier, GSTIN or document number" value={query} onChange={e=>setQuery(e.target.value)}/>
    <div className="mt-3 flex justify-between gap-2 border-b pb-3 text-sm font-semibold">
      <span>{visible.length} of {rows.length} records</span>
      <span>{rupees(visible.reduce((sum,i)=>sum+documentTax(i,source),0))}</span>
    </div>
    <ul className="divide-y divide-stone-200 text-[13px]">
      {visible.map((i,index)=>{
        const s = i[source]!;
        return <li key={i.key+index} className="py-3">
          <div className="flex flex-wrap justify-between gap-x-3 font-semibold">
            <span className="break-all">{s.invoiceNo || s.voucherNumber || "No document number"}</span>
            <span className="tabular-nums">{rupees(documentTax(i,source))}</span>
          </div>
          <p className="mt-1 break-words">{s.supplierName || i.gstin}</p>
          <p className="text-xs text-stone-600">{fmtDate(s.invoiceDate)} · {i.gstin}</p>
          {i.books?.period && i.g2b?.period && i.books.period !== i.g2b.period &&
            <p className="mt-1 text-xs text-emerald-800">Tally {periodLabel(i.books.period)} · GSTR-2B {periodLabel(i.g2b.period)}</p>}
        </li>;
      })}
    </ul>
    {!visible.length && <p className="py-4 text-sm">No records match this search.</p>}
  </Drawer>;
}

export function CalculationDetails({figures,run,onCross,wholeRun}:{
  figures: Figures; run:GstRun; onCross:()=>void; wholeRun:boolean;
}) {
  const [selection,setSelection] = useState<Selection|null>(null);
  const {books,portal,return3B} = figures;
  const {movement} = run.run.totals;
  const linked = run.items.filter(i=>i.books && i.g2b);
  const cross = linked.filter(i=>i.books?.period && i.g2b?.period && i.books.period !== i.g2b.period);
  const approximate = linked.filter(i=>i.matchType==="fuzzy").length;
  const passed = linked.filter(i=>i.bucket==="matched").length;
  const period = run.run.periods.map(periodLabel).join(", ");
  const sources = [
    {name:"Tally", description:"Purchases after debit notes", amount:books.incomplete ? undefined : books.total, data:books},
    {name:"GSTR-2B", description:"Supplier GST after notes, excluding reverse charge", amount:portal.total, data:portal},
    {name:"GSTR-3B", description:"Input tax credit after reversals", amount:return3B?.net, data:null},
  ];
  return <>
    <details className="group/explain border-t border-stone-200 px-5 text-[13px] sm:px-6">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 py-3 font-medium text-[#15614f]">
        How we calculated these figures <ChevronDown className="size-4 group-open/explain:rotate-180"/>
      </summary>
      <div className="mb-4 divide-y divide-stone-200 border-y border-stone-200 tabular-nums">
        {sources.map(({name,description,amount,data})=>
          <details key={name} className="group/source">
            <summary className="grid cursor-pointer list-none grid-cols-[auto_1fr_auto] items-center gap-x-2 gap-y-1 py-3 sm:grid-cols-[auto_6rem_1fr_auto]">
              <ChevronDown className="size-4 text-stone-500 group-open/source:rotate-180"/>
              <strong>{name}</strong>
              <span className="col-span-3 row-start-2 text-stone-600 sm:col-span-1 sm:row-auto">{description}</span>
              <strong className="text-right">{amount===undefined ? "Incomplete" : rupees(amount)}</strong>
            </summary>
            <div className="mb-3 rounded-lg bg-[#faf9f6] px-3 py-2 sm:px-5">
              {data?.incomplete ? <p>Older duplicate bookings lack voucher amounts. Recalculate using saved data.</p> : data ? <>
                {data.groups.filter(g=>!g.excluded).map(g=>
                  <div key={g.key} className={row}>
                    <button className={link} onClick={()=>setSelection({title:name+" · "+g.label+" · "+period,source:data.source,rows:g.rows})}>
                      {g.label} ({g.rows.length}) <ArrowRight className="size-3.5"/>
                    </button>
                    <span>{rupees(g.amount)}</span>
                  </div>)}
                <div className={row+" border-t border-stone-200 font-semibold"}><span>Document GST</span><span>{rupees(data.total)}</span></div>
                {data.groups.some(g=>g.excluded) && <h4 className="mt-2 font-medium text-stone-600">Excluded from this total</h4>}
                {data.groups.filter(g=>g.excluded).map(g=>
                  <div key={g.key} className={row}>
                    <button className={link} onClick={()=>setSelection({title:name+" · "+g.label+" · "+period,source:data.source,rows:g.rows})}>
                      {g.label} ({g.rows.length}) <ArrowRight className="size-3.5"/>
                    </button>
                    <span>{rupees(g.amount)}</span>
                  </div>)}
                <p className="mt-2 text-xs leading-relaxed text-stone-600">{data.source==="books"
                  ? "Uses the Tally booking month. Check whether purchase debit notes relate to supplier credit notes. The saved Tally import does not identify reverse charge separately."
                  : "Uses the GSTR-2B statement month. Review reverse charge separately. Records found only in GSTR-2A are excluded."}</p>
              </> : return3B ? <>
                <div className={row}><span>4A · Gross ITC</span><span>{rupees(return3B.gross)}</span></div>
                <div className={row}><span>4B · Less reversals</span><span>{rupees(-return3B.reversed)}</span></div>
                <div className={row+" border-t border-stone-200 font-semibold"}><span>4C · Net ITC</span><span>{rupees(return3B.net)}</span></div>
                <p className="mt-2 text-xs text-stone-600">Reported 4C agrees with 4A minus 4B. GSTR-3B has no invoice list here.</p>
              </> : <p>{figures.returnIssue}</p>}
            </div>
          </details>)}
      </div>
      <div className="grid gap-4 pb-5 leading-relaxed text-stone-600 md:grid-cols-2">
        <div><h3 className="mb-1 font-semibold text-stone-900">Why amounts can differ</h3>
          <p>Purchases and supplier reports can fall in different months. GSTR-3B also reflects reversals and may cover other credits.</p>
          {cross.length>0 && <button className={link+" mt-1"} onClick={onCross}>Check {cross.length} cross-month links <ArrowRight className="size-3.5"/></button>}
        </div>
        <div><h3 className="mb-1 font-semibold text-stone-900">How matching works</h3>
          <p>We linked {linked.length} of {run.items.filter(i=>i.books).length} Tally records using supplier and document details. {approximate} links are approximate. {passed} records passed all checks.</p>
          {wholeRun && movement.hasPrior && <p>Since the previous run, {movement.resolved} now match and {movement.opened} were newly flagged.</p>}
        </div>
      </div>
    </details>
    {selection && <Records selection={selection} close={()=>setSelection(null)}/>}
  </>;
}
