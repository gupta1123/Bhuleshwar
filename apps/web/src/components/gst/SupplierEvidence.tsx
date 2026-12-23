"use client";

import { useEffect, useRef, useState } from "react";
import { apiFetch } from "@/lib/api-client";
import { fmtDate, inr, isGstDemo, type GstItem, type GstScopeInput } from "@/lib/gst-client";
import { btn } from "./gst-ui";

type Evidence = {
  ledger:string; invoice:string; invoiceDate:string; companyName:string; dateFrom:string; dateTo:string; otherAdvances:number;
  voucherLines:{ledger:string;amount:number|null}[]|null;
  entries:{date:string; type:string; number:string; kind:string; amount:number|null}[];
};

export function SupplierEvidence({item,scope,preview,runId}:{runId:string;item:GstItem;scope:GstScopeInput;preview:boolean}) {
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
    <p>{item.g2b?.itcAvailable==="N" ? "2B marks ITC unavailable. " : ""}Invoice-level ITC claim and eligibility unverified.</p>
    {live && item.bucket!=="duplicate" && ledger && ledger!==item.gstin && ledger!=="—" && book?.invoiceNo && book.invoiceDate &&
      <button type="button" className={btn} disabled={busy} onClick={check}>{busy?"Checking Tally…":"Check bill references in Tally"}</button>}
    {message && <p>{message}</p>}
    {result && <div className="space-y-1 rounded-lg border p-3">
      <b>{result.invoice} · {fmtDate(result.dateFrom)} – {fmtDate(result.dateTo)}</b>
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
      {!!result.otherAdvances && <p>Other advance entries · {result.otherAdvances} (not linked)</p>}
      <p>Reference matches alone do not confirm settlement.</p>
    </div>}
  </section>;
}
