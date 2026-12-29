"use client";

import { useEffect, useRef, useState } from "react";
import { apiFetch } from "@/lib/api-client";
import { fmtDate, inr, isGstDemo, type GstItem, type GstScopeInput } from "@/lib/gst-client";
import {rateConflict,rateSource} from "./invoice-review";
import { btn } from "./gst-ui";

type Activity = {advance:number;onAccount:number;unallocated:number};
type Ledger = {
  opening:number|null;closing:number|null;variance:number|null;billNet:number|null;
  incomplete:boolean;transactionCount:number;paymentFirst?:boolean;
  transactions:(Activity & {date:string;type:string;number:string;amount:number})[];
  activity:(Activity & {month:string;type:string;count:number;debit:number;credit:number})[];
};
const balance = (v:number|null) => v==null ? "Unavailable" : inr(Math.abs(v))+(v<0?" Dr":v>0?" Cr":"");

function LedgerDetails({data}:{data:Ledger}) {
  const {opening,closing,variance,billNet,activity,transactions,transactionCount}=data;
  const adjustments=transactions.filter(t=>t.advance || t.onAccount || t.unallocated);
  const partial=transactionCount>transactions.length;
  return <div className="mt-3 space-y-2 border-t border-stone-200 pt-3 tabular-nums">
    <div className="flex flex-wrap justify-between gap-1 font-semibold"><span>Net against this bill</span><span>{billNet==null?"Unverified":balance(billNet)}</span></div>
    {data.paymentFirst && <p>Payment opened this reference before the purchase was applied.</p>}
    <details>
      <summary className="cursor-pointer font-medium">Supplier account · {transactionCount} vouchers</summary>
      <div className="mt-2 flex flex-wrap justify-between gap-2">
        <span>Opening {balance(opening)}</span><span>Closing {balance(closing)}</span>
      </div>
      <p className={variance===0?"text-emerald-800":"text-amber-900"}>{variance===0?"Ledger movements agree with the closing balance.":variance==null?"Balance check incomplete.":"Unexplained difference · "+balance(variance)}</p>
      <p className="my-2 text-xs">Supplier totals include other bills. Advances and on-account payments need a bill allocation before they can settle this invoice.</p>
      {data.incomplete && <p>Some entries lack a date or amount. Totals may be partial.</p>}
      <div className="max-h-56 overflow-auto">
        <table className="w-full text-right text-xs"><thead className="sticky top-0 bg-white"><tr><th className="text-left">Month · Type</th><th>Debit</th><th>Credit</th></tr></thead>
        <tbody>{activity.map((a,i)=><tr key={i} className="border-t border-stone-100">
          <td className="py-1 text-left">{a.month} · {a.type} ({a.count})</td><td>{inr(a.debit)}</td><td>{inr(a.credit)}</td>
        </tr>)}</tbody></table>
      </div>
      {partial && <p>Showing {transactions.length} of {transactionCount} vouchers. Monthly totals include all returned movements.</p>}
      <details className="mt-2">
        <summary className="cursor-pointer">Voucher history</summary>
        <div className="max-h-56 overflow-auto">{transactions.map((t,i)=><div key={i} className="flex flex-wrap justify-between gap-1 border-t py-1">
          <span>{fmtDate(t.date)} · {t.type} {t.number}</span><span>{balance(t.amount)}</span>
        </div>)}</div>
      </details>
    </details>
    {partial && activity.some(a=>a.advance || a.onAccount || a.unallocated) && <details>
      <summary className="cursor-pointer">Supplier adjustments by month</summary>
      {activity.filter(a=>a.advance || a.onAccount || a.unallocated).map((a,i)=><div key={i}>{a.month} · {a.type} · Advances {balance(a.advance)} · On account {balance(a.onAccount)} · Unallocated {balance(a.unallocated)}</div>)}
    </details>}
    {adjustments.length>0 && <details>
      <summary className="cursor-pointer text-amber-900">Advances and unallocated amounts ({adjustments.length}{partial?"+":""})</summary>
      <div className="max-h-52 overflow-auto">{adjustments.map((t,i)=><div key={i} className="border-t py-1">
        <span>{fmtDate(t.date)} · {t.type} {t.number}</span>
        {!!t.advance && <p>Advance · {balance(t.advance)}</p>}
        {!!t.onAccount && <p>On account · {balance(t.onAccount)}</p>}
        {!!t.unallocated && <p>Without bill allocation · {balance(t.unallocated)}</p>}
      </div>)}</div>
    </details>}
  </div>;
}

type Evidence = {
  supplierLedger?:Ledger;
  ledger:string; invoice:string; invoiceDate:string; companyName:string; dateFrom:string; dateTo:string; otherAdvances:number;
  voucherLines:{ledger:string;amount:number|null}[]|null;
  entries:{date:string; type:string; number:string; kind:string; amount:number|null}[];
};

export function SupplierEvidence({item,scope,preview,runId,timing}:{timing?:boolean;runId:string;item:GstItem;scope:GstScopeInput;preview:boolean}) {
  const book = item.books ?? item.g2b?.laterBooking;
  const ledger = book?.supplierName;
  const [result,setResult] = useState<Evidence>();
  const [message,setMessage] = useState("");
  const [busy,setBusy] = useState(false);
  const active = useRef<AbortController|null>(null);
  useEffect(()=>()=>active.current?.abort(),[]);
  const live = !preview && scope.connectionId!=="local-snapshot" && !isGstDemo();
  async function check() {
    if (!live || !ledger || !book || busy) return;

    const controller = new AbortController();
    active.current = controller;
    const {signal} = controller;
    setBusy(true);
    setMessage("");
    setResult(undefined);
    try {
      const request = async (commandId?:string) => {
        const response = await apiFetch("/api/gst/evidence",{
          method:"POST", signal, cache:"no-store", headers:{"content-type":"application/json"},
          body:JSON.stringify({...scope,runId,itemKey:item.key,commandId}),
        });
        const payload = await response.json().catch(()=>({}));
        if (response.status===403) throw new Error("Ask your administrator for GST invoice evidence access under Purchases.");
        if (!response.ok || !payload.command?.id) throw new Error(payload.error || "Supplier ledger unavailable.");
        return payload.command;
      };
      const queued = await request();
      for (let i=0;i<100;i++) {
        await new Promise(resolve=>setTimeout(resolve,2500));
        if (signal.aborted) return;
        const cmd = await request(queued.id);
        if (cmd.status==="failed" || cmd.status==="canceled") throw new Error("Tally could not check the supplier ledger.");
        if (cmd.status!=="succeeded") continue;
        const data:Evidence = cmd.result?.supplierEvidence;
        if (data?.ledger!==ledger || data.invoice!==book.invoiceNo || data.invoiceDate!==book.invoiceDate || !Array.isArray(data.entries))
          throw new Error("No verified reference data. Check the connector version.");
        setResult(data);
        return;
      }
      throw new Error("Tally did not respond in time.");
    } catch (error) {
      if (!signal.aborted) setMessage(error instanceof Error ? error.message : "Read failed.");
    } finally { if (!signal.aborted) setBusy(false); }
  }
  return <section className="mt-3 space-y-2 text-[12.5px] text-stone-700" aria-live="polite">
    {!timing && <p>{item.g2b?.itcAvailable==="N" ? "2B marks ITC unavailable. " : ""}Invoice-level ITC claim and eligibility unverified.</p>}
    {live && item.bucket!=="duplicate" && ledger && ledger!==item.gstin && ledger!=="—" && book?.invoiceNo && book.invoiceDate &&
      <button type="button" className={btn} disabled={busy} onClick={check}>{busy?"Checking Tally…":"Check bill references in Tally"}</button>}
    {message && <p>{message}</p>}
    {result && <div className="space-y-1 rounded-lg border p-3">
      <b>{result.invoice} · {fmtDate(result.dateFrom)} – {fmtDate(result.dateTo)}</b>
      {result.voucherLines && rateConflict(rateSource(item).side,result.voucherLines) &&
        <p className="text-amber-900">The GST rate in a Tally ledger name differs from {rateSource(item).name}. Check the ledger and original invoice.</p>}
      {result.voucherLines?.length ? <details>
        <summary className="cursor-pointer font-medium">Voucher ledger lines</summary>
        {result.voucherLines.map((line,i)=><div key={i} className="flex flex-wrap justify-between gap-1">
          <span>{line.ledger}</span><span>{line.amount==null?"—":inr(line.amount)}</span>
        </div>)}
      </details> : <p>Could not identify a unique original voucher.</p>}
      {result.entries.map((e,i)=><div key={i} className="flex flex-wrap justify-between gap-1">
        <span>{fmtDate(e.date)} · {e.type} {e.number} · {e.kind}</span>
        <span>{e.amount==null?"—":inr(e.amount)}</span>
      </div>)}
      {!result.entries.length && <p>No exact bill reference found.</p>}
      {result.supplierLedger && <LedgerDetails data={result.supplierLedger}/> }
      {!result.supplierLedger && !!result.otherAdvances && <p>Other advance entries · {result.otherAdvances} (not linked)</p>}
      <p>Reference matches alone do not confirm settlement.</p>
    </div>}
  </section>;
}
