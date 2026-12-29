"use client";

import { supplierSource, supplierDirectory, requiredRuns, type SupplierSource } from "./gst-suppliers";
import { documentBreakdown } from "./gst-figures";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Plug } from "lucide-react";
import { ago, gstCall, inr, periodLabel, type GstRun, type GstScopeInput } from "@/lib/gst-client";
import { reviewPairs, supplierActions } from "./invoice-review";
import { riskOf, SupplierPanel } from "./GstViews";
import { ACTIONS_ENABLED, Alert, btn, btnPrimary, Empty, inputCls, Panel, Pill, td, th } from "./gst-ui";

// The engine marks a supplier "non-filer" when even one invoice is unreported, which is wrong for a
// supplier with most invoices matched. Show what the numbers actually say instead.
function matchStatus(invoices: number, open: number, kind: "normal" | "shift" | "notInTally" | "noGst" = "normal"): { label: string; tone: "ok" | "warn" | "bad" | "info" | "stone" } {
  if (kind === "shift") return {label:"Booked in another month",tone:"info"};
  if (open === 0) return { label: "No pending review", tone: "ok" };
  // Nothing to match against: every invoice is missing from Tally, or the Tally vouchers carry no GST.
  if (kind === "notInTally") return { label: "Portal only", tone: "info" };
  if (kind === "noGst") return { label: "No GST in Tally", tone: "stone" };
  if (open >= invoices) return { label: "All need review", tone: "bad" };
  return { label: `${open} of ${invoices} need review`, tone: "warn" };
}

type Supplier = { gstin: string; legalName: string | null; tradeName: string | null; status: string; taxpayerType: string; verifiedAt: string; warning: string | null };

export function SuppliersView({ periods, active, latest, history, period, scope, onCount, onChanged, onPreview }: {
  onChanged:()=>Promise<void>; onPreview?:import("./GstViews").PreviewDecision;
  onCount: (count:number|null)=>void;
  periods:string[]; active: GstRun | null; latest: GstRun; history: {id:string;periods:string[]}[]; period:string; scope:GstScopeInput;
}) {
  const [all,setAll] = useState(false);
  const [source,setSource] = useState<"all" | SupplierSource>("all");
  const [query,setQuery] = useState("");
  const [extras,setExtras] = useState<GstRun[]>([]);
  const [failed,setFailed] = useState(false);
  const [profiles, setProfiles] = useState<Record<string, Supplier>>({});
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [openGstin, setOpenGstin] = useState<string | null>(()=>onPreview?new URLSearchParams(window.location.search).get("supplier"):null);
  const targets = useMemo(() => requiredRuns([{id:latest.run.id,periods:latest.run.periods},...history]),[latest,history]);
  const saved = useMemo(() => {
    const known = [latest, ...(active ? [active] : []), ...extras];
    return targets.flatMap(target => known.find(r => r.run.id === target.id) ?? []);
  },[targets,latest,active,extras]);
  const waiting = all && saved.length < targets.length;
  useEffect(() => {
    if (!waiting || failed) return;
    let stopped = false;
    const missing = targets.find(t => !saved.some(r => r.run.id === t.id))!;
    gstCall<{result:GstRun|null}>("GET","/api/gst/reconcile",scope,{runId:missing.id})
      .then(({result})=>{
        if (stopped) return;
        if (!result || result.run.id !== missing.id || result.run.gstin !== latest.run.gstin) throw new Error();
        setExtras(prev=>[...prev,result]);
      }).catch(()=>{if(!stopped)setFailed(true);});
    return ()=>{stopped=true;};
  },[waiting,failed,saved,targets,scope,latest]);
  const directory = useMemo(() => all ? supplierDirectory(saved) : supplierDirectory(active ? [active] : [],periods),
    [all,saved,active,periods]);
  useEffect(()=>{
    onCount(waiting ? 0 : directory.rows.length);
    return ()=>onCount(null);
  },[onCount,waiting,directory.rows.length]);
  const ranked = useMemo(()=>directory.rows.map(row=>{
    const actions = supplierActions(row.items,directory.periods);
    const pairs=reviewPairs(actions);
    const open=actions.filter(i=>!i.g2b || !pairs.has(i));
    const books = documentBreakdown(row.books,"books",directory.periods);
    const claimed = books.total / 100;
    const kind = !row.books.length ? row.items.some(i=>i.books || i.g2b?.laterBooking) ? "shift" : "notInTally"
      : row.books.every(i=>!i.books?.tax.total) ? "noGst" : "normal";
    return {...row, claimed, incomplete:books.incomplete, invoices:row.items.length, exceptions:open.length,
      badge:pairs.size ? {label:open.length+" to review",tone:"warn" as const} : matchStatus(row.items.length,open.length,kind),
      hasPair:pairs.size>0, atRisk:actions.reduce((sum,i)=>sum+riskOf(i),0)};
  }).sort((a,b)=>b.atRisk-a.atRisk || b.claimed-a.claimed || a.gstin.localeCompare(b.gstin)),[directory]);
  const suppliers = ranked.filter(row => {
    if (source !== "all" && supplierSource(row)!==source) return false;
    return [row.gstin,row.name,profiles[row.gstin]?.legalName,profiles[row.gstin]?.tradeName].join(" ").toLowerCase().includes(query.trim().toLowerCase());
  });
  const gstins = waiting ? "" : ranked.map(s=>s.gstin).join(",");
  useEffect(()=>{
    if (!gstins) return;
    let stopped = false;
    const ids=gstins.split(",");
    async function load() {
      for(let i=0;i<ids.length && !stopped;i+=100){
        const {suppliers}=await gstCall<{suppliers:Supplier[]}>("GET","/api/gst/suppliers",scope,{gstins:ids.slice(i,i+100).join(",")});
        if(!stopped)setProfiles(prev=>({...prev,...Object.fromEntries(suppliers.map(s=>[s.gstin,s]))}));
      }
    }
    void load().catch(()=>undefined);
    return ()=>{stopped=true;};
  },[gstins,scope]);

  async function check(gstin: string, refresh: boolean) {
    setBusy(gstin); setError("");
    try {
      const r = await gstCall<{ profile: Supplier }>("POST", "/api/gst/suppliers", scope, { gstin, refresh });
      setProfiles((cur) => ({ ...cur, [gstin]: r.profile }));
    } catch (e) { setError(e instanceof Error ? e.message : "Lookup failed."); } finally { setBusy(""); }
  }

  // Status checks are hidden while actions are off; a column of "Not checked" only adds noise.
  const showStatus = ACTIONS_ENABLED || Object.keys(profiles).length > 0;
  const rupees = (n: number) => inr(Math.round(n));
  const filters = [
    ["all","All suppliers",ranked.length],
    ["both","In both",directory.both],
    ["books","Tally only",directory.tally-directory.both],
    ["portal","GST portal only",directory.portal-directory.both],
  ] as const;
  const explanation = {
    all:"Every GSTIN found in Tally or the GST portal.",
    both:"Found in both sources. Individual invoices may still differ.",
    books:"Booked in Tally. No GSTR-2A or 2B record in the selected months.",
    portal:"Reported in GSTR-2A or GSTR-2B. No Tally booking in the selected months.",
  };
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-lg border border-[#ded8d0] bg-white p-1" role="group" aria-label="Supplier period">
          {[false,true].map(value=><button key={String(value)} aria-pressed={all===value}
            onClick={()=>{setAll(value);setOpenGstin(null);setSource("all");}}
            className={`rounded-md px-3 py-1.5 text-[13px] font-medium ${all===value?"bg-[#302a25] text-white":"text-stone-600 hover:bg-stone-100"}`}>
            {value?"All months":periods.length>1?"Selected months":"This month"}</button>)}
        </div>
        <input type="search" className={inputCls+" w-full sm:max-w-[300px]"} value={query}
          onChange={e=>setQuery(e.target.value)} aria-label="Search suppliers" placeholder="Search supplier or GSTIN" />
      </div>
      {waiting ? failed ? <Alert tone="bad">Couldn’t load every saved month. <button className="underline" onClick={()=>setFailed(false)}>Retry</button></Alert>
        : <p role="status" className="text-sm text-stone-600">Loading saved reconciliations…</p> : <>
      <div className="overflow-hidden rounded-xl border border-[#ded8d0] bg-white">
        <div className="grid grid-cols-2 sm:grid-cols-4" role="group" aria-label="Supplier source">
          {filters.map(([key,label,count])=><button key={key} aria-pressed={source===key} onClick={()=>setSource(key)}
            className={`border-b-2 px-4 py-3 text-left transition-colors ${source===key?"border-[#167451] bg-[#eff8f3] text-[#135c42]":"border-transparent hover:bg-stone-50"}`}>
            <span className="block text-xs font-medium">{label}</span><span className="mt-1 block text-xl font-semibold tabular-nums">{count}</span>
          </button>)}
        </div>
        <p aria-live="polite" className="border-t border-stone-100 px-4 py-2 text-xs text-stone-600">
          {all ? <span title={directory.periods.map(periodLabel).join(", ")}>{directory.periods.length} reconciled {directory.periods.length===1?"month":"months"}</span> : periods.length>1?periods.length+" selected months":periodLabel(period)}
          {" · "}{explanation[source]}
        </p>
      </div>
      {!suppliers.length ? <p className="rounded-xl border bg-white p-5 text-sm text-stone-600">{query ? "No suppliers match your search." : "No suppliers in this selection."}</p> : <>
      {ACTIONS_ENABLED && <p className="text-[11.5px] text-[#6b6157]">A status check uses one GST call and is saved for 60 days. It runs only when you press Check.</p>}
      {error && <Alert tone="bad">{error}</Alert>}
      <section className="overflow-hidden rounded-xl border border-[#ded8d0] bg-white">
        <div className="overflow-x-auto">
        <table className="w-full min-w-[820px] border-collapse text-left">
          <thead>
            <tr><th className={th}>Supplier</th><th className={`${th} text-right`}>Records</th><th className={`${th} text-right`}>Needs review</th><th className={`${th} text-right`}>Tally GST after notes</th><th className={`${th} text-right`}>GST to check</th><th className={th}>Matching</th>{showStatus && <th className={th}>GST registration</th>}</tr>
          </thead>
          <tbody>
            {suppliers.map((s) => {
              const profile = profiles[s.gstin];
              return (
                <tr key={s.gstin} onClick={() => setOpenGstin(s.gstin)} tabIndex={0} onKeyDown={(e) => { if (e.key === "Enter") setOpenGstin(s.gstin); }}
                  className="h-[52px] cursor-pointer border-b border-[#ece6dc] hover:bg-[rgba(237,230,217,0.42)] focus:bg-[rgba(237,230,217,0.42)] focus:outline-none">
                  <td className={td}><span className="block min-w-[220px] max-w-[40ch] whitespace-normal break-words leading-snug text-[12.5px] font-medium text-[#1a1a1a]">{(s.name && s.name.toUpperCase() !== s.gstin.toUpperCase() ? s.name : "") || profile?.legalName || <span className="italic text-[#6b6157]">Name unavailable</span>}</span><span className="font-mono text-[11.5px] text-[#6b6157]">{s.gstin}</span></td>
                  <td className={`${td} text-right tabular-nums`}>{s.invoices}</td><td className={`${td} text-right tabular-nums`}>{s.exceptions}</td><td className={`${td} text-right tabular-nums`}>{s.incomplete ? "Recalculate" : s.books.length ? rupees(s.claimed) : "—"}</td>
                  <td className={`${td} text-right font-semibold tabular-nums ${s.hasPair ? "text-stone-700" : s.atRisk ? "text-[#991b1b]" : "text-[#b5a99a]"}`}>{s.atRisk >= 1 ? rupees(s.atRisk) : "—"}</td>
                  <td className={td}><Pill tone={s.badge.tone}>{s.badge.label}</Pill></td>
                  {showStatus && <td className={td} onClick={(e) => e.stopPropagation()}>
                    {profile ? (
                      <div>
                        <Pill tone={profile.warning ? "bad" : "ok"}>{profile.status} · {profile.taxpayerType || "n/a"}</Pill>
                        <div className="mt-0.5 text-[11.5px] text-[#6b6157]">checked {ago(profile.verifiedAt)}</div>
                        {profile.warning && <div className="text-[11.5px] text-[#991b1b]">{profile.warning}</div>}
                      </div>
                    ) : ACTIONS_ENABLED ? (
                      <button disabled={!!busy} onClick={() => check(s.gstin, false)} className={btn}>
                        {busy === s.gstin ? "Checking…" : "Check"}
                      </button>
                    ) : <span className="text-[12px] text-[#b5a99a]">Not checked</span>}
                  </td>}
                </tr>
              );
            })}
          </tbody>
        </table>
        </div>
      </section>
      {(() => {
        const at = suppliers.findIndex((x) => x.gstin === openGstin);
        if (at < 0) return null;
        const cur = suppliers[at];
        return <SupplierPanel key={cur.gstin} scope={scope} onChanged={onChanged} onPreview={onPreview}
          run={{...(all?latest:active!),items:cur.items,run:{...(all?latest:active!).run,periods:directory.periods}}}
          historyOnly={all || active?.run.id!==latest.run.id} gstin={cur.gstin} onClose={() => setOpenGstin(null)}
          onStep={{ pos: at + 1, total: suppliers.length, go: (d) => setOpenGstin(suppliers[at + d]?.gstin ?? openGstin) }} />;
      })()}
      </>}
      </>}
    </div>
  );
}

type Status = {
  connected: boolean; defaults?: { gstin: string; username: string } | null; gstin?: string; username?: string; status?: string; sessionExpiry?: string; verifiedAt?: string;
  callsLast24h?: number; dailyCap?: number; snapshots?: { returnType: string; period: string; fetchedAt: string; isFinal: boolean }[];
};

export function ConnectView({ scope }: { scope: GstScopeInput }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [gstin, setGstin] = useState("");
  const [username, setUsername] = useState("");
  const [otp, setOtp] = useState("");
  const [sent, setSent] = useState(false);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => gstCall<Status>("GET", "/api/gst/status", scope).then(setStatus).catch((e: Error) => setMessage(e.message)), [scope]);
  useEffect(() => { void load(); }, [load]);

  async function run(action: () => Promise<unknown>, done: string) {
    setBusy(true); setMessage("");
    try { await action(); setMessage(done); await load(); } catch (e) { setMessage(e instanceof Error ? e.message : "Failed."); } finally { setBusy(false); }
  }

  const active = status?.connected && status.status === "active";
  const known = status?.connected ? { gstin: status.gstin ?? "", username: status.username ?? "" } : status?.defaults ?? null;
  const [editing, setEditing] = useState(false);
  return (
    <div className="space-y-4">
      <Panel title="GST account" action={status?.connected ? <Pill tone={active ? "ok" : "bad"}>{active ? "Connected" : "Session ended"}</Pill> : undefined}>
        {!status ? <p className="text-xs text-[#6b6157]">{message || "Loading…"}</p> : status.connected ? (
          <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-xs">
            <dt className="text-[#6b6157]">GSTIN</dt><dd className="font-mono text-[#1a1a1a]">{status.gstin}</dd>
            <dt className="text-[#6b6157]">Portal user</dt><dd className="text-[#1a1a1a]">{status.username}</dd>
            <dt className="text-[#6b6157]">Session</dt><dd className="text-[#1a1a1a]">{active ? `Valid until ${new Date(status.sessionExpiry ?? "").toLocaleDateString("en-IN")}` : "Ended. Send a new OTP below."}</dd>
            <dt className="text-[#6b6157]">GST calls</dt><dd className="text-[#1a1a1a]">{status.callsLast24h} of {status.dailyCap} in the last 24 hours</dd>
          </dl>
        ) : <Empty icon={<Plug className="h-7 w-7" />} title="No GST account connected" text="Connect this company's GST portal login to fetch GSTR-2B, 2A and 3B." />}
      </Panel>
      {status && !active && (
        <Panel title="Connect with OTP" sub="The OTP goes to the phone registered on the GST portal. One OTP keeps the connection alive for about a month.">
          <div className="flex flex-wrap items-center gap-2">
            {known && !editing ? (
              <p className="text-xs text-[#6b6157]">Account <span className="font-mono text-[#1a1a1a]">{known.gstin}</span> · {known.username} <button className="ml-1 underline" onClick={() => setEditing(true)}>Change</button></p>
            ) : (<>
            <input className={inputCls} placeholder="GSTIN" value={gstin || known?.gstin || ""} onChange={(e) => setGstin(e.target.value.toUpperCase())} />
            <input className={inputCls} placeholder="GST portal username" value={username || known?.username || ""} onChange={(e) => setUsername(e.target.value)} />
            </>)}
            <button className={btnPrimary} disabled={busy} onClick={() => run(async () => {
              await gstCall("POST", "/api/gst/otp", scope, { gstin: gstin || known?.gstin, username: username || known?.username }); setSent(true);
            }, "OTP sent.")}>Send OTP</button>
            {sent && (
              <>
                <input className={inputCls} placeholder="6-digit OTP" value={otp} onChange={(e) => setOtp(e.target.value.replace(/\D/g, "").slice(0, 6))} />
                <button className={btnPrimary} disabled={busy || otp.length !== 6} onClick={() => run(() => gstCall("POST", "/api/gst/otp/verify", scope, { gstin: gstin || known?.gstin, username: username || known?.username, otp }), "Connected.")}>Verify</button>
              </>
            )}
          </div>
        </Panel>
      )}
      {message && <Alert>{message}</Alert>}
      {status?.snapshots && status.snapshots.length > 0 && (
        <Panel title="Saved GST returns">
          <div className="overflow-x-auto"><table className="w-full min-w-[420px] text-left text-xs">
            <thead><tr className="text-[11.5px] font-bold text-[#6b6157]"><th className="pb-2 font-bold">Month</th><th className="pb-2 font-bold">GSTR-2B</th><th className="pb-2 font-bold">GSTR-3B</th><th className="pb-2 font-bold">GSTR-2A</th></tr></thead>
            <tbody>
              {Array.from(new Set(status.snapshots.map((s) => s.period))).sort().map((period) => (
                <tr key={period} className="border-t border-[#ece6dc]">
                  <td className="py-2 font-medium text-[#1a1a1a]">{period}</td>
                  {(["gstr2b", "gstr3b", "gstr2a"] as const).map((rt) => {
                    const snap = (status.snapshots ?? []).find((x) => x.period === period && x.returnType === rt);
                    return <td key={rt} className="py-2">{snap ? <span className="text-[#065f46]">Saved {ago(snap.fetchedAt)}{snap.isFinal ? "" : " (provisional)"}</span> : <span className="text-[#b5a99a]">Not saved</span>}</td>;
                  })}
                </tr>
              ))}
            </tbody>
          </table></div>
        </Panel>
      )}
    </div>
  );
}

type Settings = { tolerance: { amount: number; percent: number; dateWindowDays: number }; includeA2: boolean; fuzzy: boolean; dailyCallCap: number; minRefreshMinutes: number };

export function SettingsView({ scope }: { scope: GstScopeInput }) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [message, setMessage] = useState("");
  useEffect(() => { gstCall<Settings>("GET", "/api/gst/settings", scope).then(setSettings).catch((e: Error) => setMessage(e.message)); }, [scope]);
  if (!settings) return <Panel><p className="text-xs text-[#6b6157]">{message || "Loading…"}</p></Panel>;

  const num = (value: string) => Math.max(0, Number(value) || 0);
  const save = async () => {
    try { setSettings(await gstCall<Settings>("POST", "/api/gst/settings", scope, { ...settings })); setMessage("Saved. They apply to the next reconcile."); }
    catch (e) { setMessage(e instanceof Error ? e.message : "Could not save."); }
  };
  const field = (label: string, hint: string, value: number, set: (n: number) => void) => (
    <label className="block text-xs">
      <span className="font-medium text-[#3d3530]">{label}</span><span className="ml-2 text-[11.5px] text-[#6b6157]">{hint}</span>
      <input className={`${inputCls} mt-1.5 block w-40`} type="number" min={0} value={value} onChange={(e) => set(num(e.target.value))} />
    </label>
  );
  return (
    <div className="grid items-start gap-3 lg:grid-cols-2">
    <Panel title="Matching rules" sub="Applied on the next reconciliation" className="space-y-4">
      {field("Amount tolerance (₹)", "applies separately to the taxable value and each GST head", settings.tolerance.amount, (n) => setSettings({ ...settings, tolerance: { ...settings.tolerance, amount: n } }))}
      {field("Percent tolerance (%)", "0 uses only the rupee tolerance", settings.tolerance.percent, (n) => setSettings({ ...settings, tolerance: { ...settings.tolerance, percent: n } }))}
      {field("Date window (days)", "invoice date may differ by this much", settings.tolerance.dateWindowDays, (n) => setSettings({ ...settings, tolerance: { ...settings.tolerance, dateWindowDays: n } }))}
      <label className="flex items-center gap-2 text-xs text-[#3d3530]"><input type="checkbox" className="h-[15px] w-[15px] accent-[#2d2d2d]" checked={settings.fuzzy} onChange={(e) => setSettings({ ...settings, fuzzy: e.target.checked })} /> Link invoices with slightly different numbers</label>
      <label className="flex items-center gap-2 text-xs text-[#3d3530]"><input type="checkbox" className="h-[15px] w-[15px] accent-[#2d2d2d]" checked={settings.includeA2} onChange={(e) => setSettings({ ...settings, includeA2: e.target.checked })} /> Also compare with GSTR-2A</label>
    </Panel>
    <Panel title="GST call limits" sub="Every call to the GST portal costs money" className="space-y-4">
      {field("Daily call limit", "stops runaway cost", settings.dailyCallCap, (n) => setSettings({ ...settings, dailyCallCap: n }))}
      {field("Minimum minutes between refreshes", "of the same return", settings.minRefreshMinutes, (n) => setSettings({ ...settings, minRefreshMinutes: n }))}
      <div className="flex items-center gap-3"><button className={btnPrimary} onClick={save}>Save settings</button>{message && <span className="text-[11.5px] text-[#3d3530]">{message}</span>}</div>
    </Panel>
    </div>
  );
}
