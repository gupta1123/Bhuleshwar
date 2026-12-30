"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Info } from "lucide-react";
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { AppShell } from "@/components/dashboard/AppShell";
import { type DataAction, MonthBar, monthsOf, financialYear } from "./MonthBar";
import { PageHeader } from "@/components/dashboard/PageHeader";
import { Loader2, Plug, Settings } from "lucide-react";
import {
  ago, gstCall, isGstDemo, periodLabel, recentPeriods, resolveGstScope, rememberCompany, loadGstCompanies,
  type GstMonth, type GstRun, type GstScopeInput,
} from "@/lib/gst-client";
import { needsReview, reviewQueue } from "./invoice-review";
import { OverviewView, ReviewView, scopeRun } from "./GstViews";
import { supplierDirectory, withSupplierNames } from "./gst-suppliers";
import { ConnectView, SettingsView, SuppliersView } from "./GstAdminViews";
import { Alert, btn, btnPrimary, Drawer, Empty } from "./gst-ui";
import { useTallyConnections } from "@/components/tally/TallyStatusProvider";
import { useAccess } from "@/components/access/AccessProvider";
import { scopeKey } from "@/lib/gst-company";

const TABS = ["Overview", "Review", "Suppliers", "Connect", "Settings"] as const;
type Tab = (typeof TABS)[number];
const TAB_LABEL: Partial<Record<Tab, string>> = { Review: "Invoices", Connect: "GST account" };

// GSTR-2B for a month is generated on the 14th of the next month, so a month cannot be reconciled before then.
const availableFrom = (period: string) => { const [y, m] = period.split("-").map(Number); return new Date(y, m, 14); };
const isAvailable = (period: string) => Date.now() >= availableFrom(period).getTime();
const availText = (period: string) => `GSTR-2B for ${periodLabel(period).split(" ")[0]} is expected on ${availableFrom(period).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}`;

const importTime = (time: number) => Number.isFinite(time) ? new Date(time).toLocaleString("en-IN", {
  day:"numeric", month:"short", year:"numeric", hour:"numeric", minute:"2-digit", timeZone:"Asia/Kolkata",
}) + " IST" : "";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// GSTR-2A costs two portal calls, 2B and 3B one each; saved copies cost none.
const CALLS = { gstr2b: 1, gstr2a: 2, gstr3b: 1 } as const;
const SOURCES = ["books", "gstr2b", "gstr2a", "gstr3b"] as const;
const SOURCE_LABEL = { books: "Tally books", gstr2b: "GSTR-2B", gstr2a: "GSTR-2A", gstr3b: "GSTR-3B" } as const;

export default function GstReconciliationPage() {
  const {loading, snapshot, enforcementRequired} = useAccess();
  if (loading) return <div role="status" className="p-6 text-sm text-stone-600">Loading GST…</div>;
  if (enforcementRequired && !snapshot) return <Alert tone="warn">Couldn’t verify access to GST.</Alert>;
  return <GstCompanies/>;
}

function GstCompanies() {
  const connections = useTallyConnections();
  const [directory, setDirectory] = useState<Awaited<ReturnType<typeof loadGstCompanies>> | null>(null);
  const [scope, setScope] = useState<GstScopeInput | null>(null);
  const [unavailable, setUnavailable] = useState(false);

  // Company permissions are independent of heartbeat freshness. Fetch them in
  // parallel with the shared status read and refresh on pairing/access changes.
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    let pending: AbortController | undefined;
    async function refresh() {
      clearTimeout(timer);
      pending?.abort();
      const controller = new AbortController();
      pending = controller;
      try {
        const result = await loadGstCompanies(AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]));
        if (stopped || controller.signal.aborted) return;
        // An unchanged permission refresh must not reload the reconciliation.
        setDirectory(previous => previous && previous.preview === result.preview &&
          previous.choices.length === result.choices.length && previous.choices.every((item, index) => {
            const next = result.choices[index];
            return scopeKey(item) === scopeKey(next) && item.connectionId === next.connectionId &&
              item.companyName === next.companyName;
          }) ? previous : result);
        setUnavailable(false);
        if (!result.preview) timer = setTimeout(refresh, result.choices.length ? 90000 : 5000);
      } catch {
        if (stopped || controller.signal.aborted) return;
        setUnavailable(true);
        timer = setTimeout(refresh, 5000);
      }
    }
    function reset() {
      setDirectory(null);
      setScope(null);
      pending?.abort();
      clearTimeout(timer);
      timer = setTimeout(refresh, 0);
    }
    window.addEventListener("kalika:tally-status-invalidated", reset);
    queueMicrotask(() => { if (!stopped) void refresh(); });
    return () => {
      stopped = true;
      pending?.abort();
      clearTimeout(timer);
      window.removeEventListener("kalika:tally-status-invalidated", reset);
    };
  }, []);

  const selection = useMemo(() => {
    if (!directory) return null;
    if (directory.preview) return {choices:directory.choices, selected:directory.choices[0], offline:false};
    if (!connections && !scope) return null;
    return resolveGstScope(directory.choices, connections ?? [], scope ?? undefined);
  }, [directory, connections, scope]);
  const selected = selection?.selected ?? null;
  useEffect(() => {
    if (selected && selected !== scope) rememberCompany(selected);
    if (selection && selected !== scope) setScope(selected);
  }, [selection, selected, scope]);

  function selectCompany(key: string) {
    const next = selection?.choices.find(s => scopeKey(s) === key);
    if (next) setScope(next);
  }

  const statusUnknown = !directory?.preview && !!selected?.connectionId &&
    !connections?.some(row => row.id === selected.connectionId);
  return <CompanyReconciliation key={selected ? scopeKey(selected) : "pending"}
    scope={selected} choices={selection?.choices ?? null} tallyOffline={selection?.offline ?? true}
    unavailable={unavailable || statusUnknown} selectCompany={selectCompany} />;
}

function CompanyReconciliation({scope, choices, tallyOffline, unavailable, selectCompany}: {
  scope: GstScopeInput | null; choices: GstScopeInput[] | null; tallyOffline: boolean;
  unavailable: boolean; selectCompany: (key: string) => void;
}) {
  const [tab, setTab] = useState<Tab>("Overview");
  const [bucket, setBucket] = useState("needs");
  const [mode,setMode] = useState<DataAction | "import">("import");
  const [setupOpen, setSetupOpen] = useState(false);
  const [reviewKey, setReviewKey] = useState(0);
  const [reviewQuery, setReviewQuery] = useState("");
  const [periods, setPeriods] = useState<string[]>(() => [recentPeriods(3).find(isAvailable)!]);
  const period = periods[0];
  const [history,setHistory] = useState<{id:string;periods:string[]}[]>([]);
  const [past,setPast] = useState<GstRun|null>(null);
  const [months, setMonths] = useState<GstMonth[]>([]);
  const [run, setRun] = useState<GstRun | null>(null);
  const [busy, setBusy] = useState("");
  const [pct, setPct] = useState(0);
  const [error, setError] = useState("");
  // Until the saved result has loaded, nothing on the page may say "not saved" or offer a run.
  const [loadFailed,setLoadFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLSpanElement>(null);
  // The sticky header blurs its backdrop, which traps fixed overlays inside it, so listen on the document.
  useEffect(() => {
    if (!menuOpen) return;
    const away = (e: MouseEvent) => { if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setMenuOpen(false); };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc); };
  }, [menuOpen]);
  const picked = useRef(false);
  const currentFY = financialYear(recentPeriods(1)[0]);
  const years = useMemo(()=>[currentFY-1,currentFY],[currentFY]);
  const [gstStatus, setGstStatus] = useState<{ connected?: boolean; status?: string; sessionExpiry?: string | null; dailyCap?: number } | null>(null);

  const loadSaved = useCallback(async (current: GstScopeInput) => {
    const wanted = years.flatMap(monthsOf);
    const snapshot = current.connectionId === "local-snapshot";
    if (!snapshot) gstCall<typeof gstStatus>("GET", "/api/gst/status", current).then(setGstStatus).catch(() => undefined);
    const [latest, readiness, previous] = await Promise.all([
      gstCall<{ result: GstRun | null }>("GET", "/api/gst/reconcile", current),
      snapshot ? null : gstCall<{months:GstMonth[]}>("GET","/api/gst/readiness",current,{periods:wanted.join(",")}),
      snapshot || isGstDemo() ? null : gstCall<{runs:typeof history}>("GET","/api/gst/reconcile",current,{history:"1"}),
    ]);
    const versions = latest.result?.run.dataVersions ?? {};
    const ready = readiness ?? {months:wanted.map(period=>{
      const source = (key:string) => {
        const fetchedAt = versions[key+":"+period];
        return fetchedAt ? {fetchedAt,isFinal:false,voucherCount:0} : null;
      };
      return {period,books:source("books"),gstr2b:source("gstr2b"),gstr2a:source("gstr2a"),gstr3b:source("gstr3b")};
    })};
    if (previous) setHistory(previous.runs);
    setMonths(ready.months);
    setRun(latest.result);
    // First load: start from the months the last run used, else the months that already have saved data.
    if (!picked.current) {
      picked.current = true;
      const fromRun = latest.result?.run.periods ?? [];
      const withData = ready.months.filter((m) => m.books || m.gstr2b).map((m) => m.period);
      const start = fromRun.length ? fromRun : withData;
      const last = start.filter(p=>wanted.includes(p)).sort().pop();
      if (last) {
        const preview=snapshot?new URLSearchParams(window.location.search):null;
        if(preview?.get("supplier"))setTab("Suppliers");
        else if(preview?.has("worksheet")){setTab("Review");setReviewQuery(preview.get("find")||"");}
        const combined=snapshot && new URLSearchParams(window.location.search).get("months")==="all";
        setPeriods(preview?.get("month")&&fromRun.includes(preview.get("month")!)?[preview.get("month")!]:combined ? fromRun.filter(p=>financialYear(p)===financialYear(last)).sort() : [last]);
      }
    }
  }, [years]);

  useEffect(() => {
    if (!scope) return;
    setLoadFailed(false);
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      loadSaved(scope).catch((e: Error) => {setLoadFailed(true);setError(e.message);}).finally(() => setLoaded(true));
    });
    return () => { cancelled = true; };
  }, [scope, loadSaved]);


  const pastId = run?.run.periods.includes(period) ? undefined : history.find(h=>h.periods.includes(period))?.id;
  useEffect(()=>{
    if (!scope || !pastId) return;
    let cancelled = false;
    gstCall<{result:GstRun|null}>("GET","/api/gst/reconcile",scope,{runId:pastId})
      .then(r=>{if(!cancelled) setPast(r.result);})
      .catch(e=>{if(!cancelled)setError(e.message);});
    return ()=>{cancelled=true;};
  },[pastId,scope]);
  const byPeriod = useMemo(() => new Map(months.map((m) => [m.period, m])), [months]);
  const [readNext,setReadNext] = useState(false);
  const [year,monthNumber] = period.split("-").map(Number);
  const nextPeriod = new Date(Date.UTC(year,monthNumber,1)).toISOString().slice(0,7);
  const canReadNext = nextPeriod <= recentPeriods(1)[0] && !byPeriod.get(nextPeriod)?.gstr2b;
  const chosen = useMemo(() => periods.filter(isAvailable).sort(), [periods]);
  const gstOk = !!gstStatus?.connected && gstStatus.status !== "expired" && (!gstStatus.sessionExpiry || new Date(gstStatus.sessionExpiry).getTime() > Date.now());
  const missingCalls = useMemo(() => chosen.reduce((sum, p) => {
    const m = byPeriod.get(p);
    return sum + (m?.gstr2b ? 0 : CALLS.gstr2b) + (m?.gstr2a ? 0 : CALLS.gstr2a) + (m?.gstr3b ? 0 : CALLS.gstr3b);
  }, 0), [chosen, byPeriod]);

  async function readBooks(current: GstScopeInput, period: string) {
    const queued = await gstCall<{ commandId: string }>("POST", "/api/gst/books", current, { period });
    // A large Tally company can take a few minutes to filter by date; the connector allows 5.
    for (let attempt = 0; attempt < 140; attempt += 1) {
      await sleep(2500);
      const step = await gstCall<{ state: string; error?: string }>("GET", "/api/gst/books", current, { period, commandId: queued.commandId });
      if (step.state === "saved") return;
      if (step.state === "failed") throw new Error(step.error || "Tally could not read the purchase books.");
    }
    throw new Error("Tally is taking too long. Check the connector is running and try again.");
  }

  // Only an explicit import can request portal data.
  async function sync(operation: "import" | "refresh" | "recalculate") {
    const refreshBooks = operation === "refresh";
    if (!scope || scope.connectionId==="local-snapshot" || busy || !chosen.length) return;
    const needsTally = refreshBooks || (operation === "import" && chosen.some((p) => !byPeriod.get(p)?.books));
    if (tallyOffline && needsTally) {
      setError("Tally is not connected. Reconnect the Bhuleshwar Local Agent to read purchases from Tally. Saved results stay available.");
      return;
    }
    setError("");
    const extra = refreshBooks && canReadNext && readNext;
    const total = Number(extra) + chosen.length * (operation === "import" ? 4 : refreshBooks ? 1 : 0) + 1;
    const failedReturns:string[]=[];
    let done = 0;
    const step = (message: string) => { setBusy(message); setPct(Math.round((done / total) * 100)); };
    try {
      for (const period of chosen) {
        if (operation === "recalculate") break;
        const month = byPeriod.get(period);
        if (refreshBooks || !month?.books) {
          step(`Reading ${periodLabel(period)} purchases from Tally…`);
          await readBooks(scope, period);
        }
        done += 1;
        if (refreshBooks) continue;
        for (const returnType of ["gstr2b", "gstr3b", "gstr2a"] as const) {
          if (!month?.[returnType]) {
            step(`Getting ${returnType.toUpperCase().replace("GSTR", "GSTR-")} for ${periodLabel(period)}…`);
            try {
              await gstCall("GET", "/api/gst/returns", scope, { returnType, period });
            } catch (e) {
              // 2A and 3B only add detail; 2B is required for the match.
              if (returnType === "gstr2b") throw e;
              failedReturns.push(SOURCE_LABEL[returnType]);
            }
          }
          done += 1;
        }
      }
      if (extra) {
        step(`Checking ${periodLabel(nextPeriod)} bookings…`);
        await readBooks(scope,nextPeriod);
        done++;
      }
      step("Matching invoices…");
      const saved = months.filter(m=>m.books && m.gstr2b && financialYear(m.period)===financialYear(period)).map(m=>m.period);
      const matchPeriods = [...new Set([...saved,...chosen])].sort();
      const result = await gstCall<{ state: string; missing?: { kind: string; period: string }[] }>("POST", "/api/gst/reconcile", scope, { periods: matchPeriods });
      if (result.state === "incomplete") {
        const gaps = (result.missing ?? []).map((m) => `${m.kind === "gstr2b" ? "GSTR-2B" : m.kind} for ${periodLabel(m.period)}`).join(", ");
        throw new Error(refreshBooks
          ? `Tally was re-read, but ${gaps} is not saved yet, so nothing was matched. Check the missing sources before importing.`
          : `Still missing: ${gaps}.`);
      }
      await loadSaved(scope);
      if(failedReturns.length) setError("Matched with partial data. Could not import "+failedReturns.join(", ")+". Retry with Complete import.");
      setBucket("needs");
      setTab("Overview");
      setSetupOpen(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong.");
      await loadSaved(scope).catch(() => undefined);
    } finally {
      setBusy("");
      setPct(0);
    }
  }

  const refreshRun = useCallback(async () => {
    if (!scope) return;
    const latest = await gstCall<{result:GstRun|null}>("GET","/api/gst/reconcile",scope,pastId?{runId:pastId}:{});
    if(pastId) setPast(latest.result); else setRun(latest.result);
  }, [scope,pastId]);

  const selectedRun = pastId ? (past?.run.id===pastId ? past : null) : run;
  const active = useMemo(()=>selectedRun && withSupplierNames(selectedRun,run),[selectedRun,run]);
  const multi=periods.length>1;
  const view = useMemo(()=>active && periods.every(p=>active.run.periods.includes(p))?scopeRun(active,periods):null,[active,periods]);
  const supplierCount = useMemo(()=>active ? supplierDirectory([active],periods).rows.length : 0,[active,periods]);
  const [directoryCount,setDirectoryCount] = useState<number|null>(null);
  const openCount = view?.items.filter(needsReview).length ?? 0;
  const hasHolds = view?.items.some(i=>reviewQueue(i)==="hold");
  const badges: Partial<Record<Tab, { n: number; tone: "bad" | "stone" }>> = view
    ? { Review: { n: tab==="Review" ? 0 : openCount, tone: openCount ? "bad" : "stone" }, Suppliers: { n: directoryCount ?? supplierCount, tone: "stone" } }
    : {};
  const snapshot = scope?.connectionId==="local-snapshot";
  const previewDecision: import("./GstViews").PreviewDecision | undefined = snapshot ? (key,decision,note,partner,swap)=>setRun(current=>current && ({
                  ...current, items:current.items.map(i=>(i.key===key || i.key===partner || swap?.keys.includes(i.key)) && (periods.includes(i.period) || periods.includes(i.g2b?.period??""))
                    ? {...i,previewSwap:swap?.status,decision:{decision,note:swap?.notes[i.key]??note,pairedWith:partner && decision!=="reopen" ? (i.key===key?partner:key) : undefined,decided_by_name:"You (preview)",decided_at:new Date().toISOString()}} : i)
                })) : undefined;
  const month = byPeriod.get(period);
  const status = (p:string) => {
    const m = byPeriod.get(p);
    const data = [run,past].find(r=>r?.run.periods.includes(p));
    if(data) {
      const rows=data.items.filter(i=>i.period===p);
      return rows.some(needsReview) ? "Needs review" : rows.some(i=>reviewQueue(i)==="hold") ? "On hold" : "Reviewed";
    }
    if(history.some(h=>h.periods.includes(p))) return "Saved";
    if(!isAvailable(p)) return "Upcoming";
    if(m?.books && m.gstr2b) return "Ready to match";
    if(SOURCES.some(k=>m?.[k])) return "Partial data";
    return "Not imported";
  };
  const select = (p:string) => {
    setPeriods([p]); setBucket(status(p)==="Reviewed"?"all":status(p)==="On hold"?"hold":"needs"); setReviewQuery(""); setError("");
  };
  const state = status(period);
  const missingSources = SOURCES.filter(k=>!month?.[k]);
  const complete = !missingSources.length;
  const staleSources = view && !snapshot ? SOURCES.filter(k=>{
    const saved=month?.[k]?.fetchedAt;
    const used=view.run.dataVersions?.[k+":"+period];
    return saved && (!used || Date.parse(saved)!==Date.parse(used));
  }) : [];
  const lastImport = Math.max(...SOURCES.map(k=>Date.parse(month?.[k]?.fetchedAt ?? "")));
  const showData = (next: typeof mode) => {
    if (!busy) setMode(next);
    setSetupOpen(true);
  };
  const openSetup = () => showData("import");
  const showInvoices = () => {
    setBucket(openCount ? "needs" : hasHolds ? "hold" : "all");
    setReviewQuery("");
    setReviewKey(key => key + 1);
    setTab("Review");
  };
  const setupLabel = state === "Not imported" ? "Start reconciliation"
    : state === "Partial data" ? "Complete import"
    : state === "Ready to match" ? "Reconcile month" : "Complete import";
  const drawerTitle = {import:setupLabel,sources:"Data sources",refresh:"Refresh from Tally",recalculate:"Recalculate reconciliation"}[mode];
  const action = busy ? { label: "Show progress", onClick: openSetup }
    : view && tab==="Review" ? undefined
    : view ? { label: openCount ? "Review differences" : "View results", onClick: showInvoices }
    : pastId || state === "Upcoming" ? undefined
    : { label: setupLabel, onClick: openSetup };
  const sourceDates = (
    <dl className="divide-y divide-stone-200 rounded-lg border border-stone-200 px-3 text-xs tabular-nums">
      {SOURCES.map(k => <div key={k} className="flex flex-wrap justify-between gap-x-2 gap-y-1 py-2.5">
        <dt className="font-medium">{SOURCE_LABEL[k]}</dt>
        <dd>{month?.[k] ? importTime(Date.parse(month[k]!.fetchedAt)) || "Saved" : "Not imported"}</dd>
      </div>)}
    </dl>
  );
  const companyPicker = (
    <select aria-label="Company and financial year" value={scope ? scopeKey(scope) : ""}
      disabled={!!busy} onChange={event => selectCompany(event.target.value)}
      className="h-8 max-w-full truncate rounded-lg border border-[#ded8d0] bg-white px-2 text-xs font-medium text-[#3d3530] focus-visible:outline-2 focus-visible:outline-[#c9a86a] disabled:opacity-60 sm:max-w-72">
      {!scope && <option disabled value="">Choose company and financial year</option>}
      {choices?.map(item => <option key={scopeKey(item)} value={scopeKey(item)}>
        {item.companyName}{item.financialYear && choices.some(other => other !== item && other.companyName === item.companyName) ? " · " + item.financialYear : ""}
      </option>)}
    </select>
  );
  const dataTab = ["Overview", "Review", "Suppliers"].includes(tab);

  return (
    <AppShell>
      <div className="min-h-full bg-[#f7f4ef] px-4 py-5 text-[#111827] sm:px-6 lg:px-8">
        <div className="gst-surface mx-auto flex w-full max-w-[1540px] flex-col gap-3">
          <PageHeader
            title="GST Reconciliation"
            className="max-sm:[&>div>div]:flex-col max-sm:[&>div>div]:items-start"
            badge={scope ? (
              <>
                {!snapshot && isGstDemo() && (
                  <span className="flex items-center gap-1.5 rounded-lg border border-[#e9d5a0] bg-[#fdf6e3] px-2.5 py-1 text-xs font-medium text-[#7a5b12] shadow-sm" title="Sample data. Nothing comes from your GST account or Tally.">
                    Demo <a href="?demo=0" className="underline">Exit</a>
                  </span>
                )}
                {choices && choices.length > 1 ? companyPicker :
                  <span className="truncate text-xs font-medium text-[#3d3530]">{scope.companyName}</span>}
              </>
            ) : undefined}
            actions={snapshot ? (
              <Popover>
                <PopoverTrigger asChild>
                  <button className="inline-flex items-center gap-1 rounded-md border border-stone-300 px-2 py-1 text-xs font-medium text-stone-700 hover:bg-white">
                    Preview <Info size={13}/>
                  </button>
                </PopoverTrigger>
                <PopoverContent align="end" collisionPadding={12} aria-label="Preview details" className="rounded-xl bg-white text-[13px] leading-relaxed text-stone-700">
                  Local preview. Remarks and selections clear on reload. No changes to Tally or GST returns.
                </PopoverContent>
              </Popover>
            ) : scope && loaded && !loadFailed ? (
              <span className="flex items-center gap-3 text-[12.5px] text-[#6b6157]">
                {busy ? (
                  <button onClick={() => setSetupOpen(true)} className="flex items-center gap-2 text-[#3d3530]" aria-live="polite" title="Show progress">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" /><span className="max-w-[34ch] truncate">{busy}</span>
                    <span className="h-1 w-16 overflow-hidden rounded-full bg-[#e8e0d4]"><i className="block h-full bg-[#16a34a] transition-[width] duration-300" style={{ width: `${Math.max(6, pct)}%` }} /></span>
                  </button>
                ) : view && <span className="hidden sm:inline">Matched {ago(view.run.createdAt)}</span>}
                <span className="relative" ref={menuRef}>
                  <button onClick={() => setMenuOpen((o) => !o)} aria-haspopup="menu" aria-expanded={menuOpen} aria-label="GST account and settings"
                    className="grid h-8 w-8 place-items-center rounded-lg text-[#3d3530] hover:bg-[#ede6d9] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#c9a86a]"><Settings className="h-4 w-4" /></button>
                  {menuOpen && (
                    <>
                      <span role="menu" className="absolute right-0 top-9 z-40 flex w-44 flex-col rounded-lg border border-[#ded8d0] bg-white py-1 text-[13px] shadow-[0_8px_24px_rgba(0,0,0,0.08)]">
                        {([["Connect", "GST account"], ["Settings", "Settings"]] as const).map(([t, label]) => (
                          <button key={t} role="menuitem" onClick={() => { setTab(t); setMenuOpen(false); }} className="px-3 py-2 text-left text-[#1a1a1a] hover:bg-[#f7f4ef]">{label}</button>
                        ))}
                      </span>
                    </>
                  )}
                </span>
              </span>
            ) : undefined}
          />

          {!scope && unavailable ? (
            <Alert tone="warn">Couldn’t load companies. Retrying…</Alert>
          ) : !scope && choices ? (
            choices.length ? <div className="rounded-xl border border-[#ded8d0] bg-white p-4">{companyPicker}</div> :
              <Empty icon={<Plug className="h-7 w-7" />} title="No linked company" text="Check the company link and server pairing in Tally Connector." action={<a href="/tally-prime?view=connection" className={btn}>Open Tally Connector</a>} />
          ) : !scope ? (
            <div role="status" className="flex items-center gap-2 text-sm"><Loader2 className="h-4 w-4 animate-spin" />Checking Tally companies…</div>
          ) : loadFailed ? <Alert tone="bad">Could not load saved results. {error} <button className="underline" onClick={()=>location.reload()}>Retry</button></Alert> : !loaded ? (
            <div className="flex items-center gap-2.5 rounded-xl border border-[#ded8d0] bg-white px-4 py-6 text-[13px] text-[#3d3530]" aria-live="polite">
              <Loader2 className="h-4 w-4 animate-spin" />Loading your saved reconciliation…
            </div>
          ) : (
            <>
              {tallyOffline && unavailable ? (
                <p role="status" className="text-sm text-stone-600">Showing saved results while we verify Tally.</p>
              ) : tallyOffline && (
                <Alert tone="warn">
                  Showing saved results{run ? ` (matched ${ago(run.run.createdAt)})` : ""}. Open this company in Tally to refresh the books.{" "}
                  <a href="/tally-prime?view=connection" className="font-medium underline">Open Tally Connector</a>
                </Alert>
              )}
              {error && !setupOpen && <Alert tone="bad">{error}</Alert>}
              <div className="gst-context">
                <nav className="flex shrink-0 gap-0.5 overflow-x-auto" role="tablist">
                {TABS.filter((name) => (["Connect", "Settings"].includes(name) ? tab === name : true)).map((name) => {
                  const badge = badges[name];
                  const active = tab === name;
                  return (
                    <button key={name} role="tab" aria-selected={active} onClick={() => { setTab(name); if (name === "Review") showInvoices(); }}
                      className={`inline-flex items-center gap-1.5 whitespace-nowrap border-b-2 px-1.5 sm:px-3.5 py-2.5 text-[12.5px] sm:text-[13.5px] ${active ? "border-[#2d2d2d] font-semibold text-[#1a1a1a]" : "border-transparent text-[#6b6157] hover:text-[#3d3530]"}`}>
                      {TAB_LABEL[name] ?? name}
                      {badge && badge.n > 0 && (
                        <span className={`rounded-full border px-[7px] py-px text-[11.5px] font-bold ${active ? "border-[#2d2d2d] bg-[#2d2d2d] text-white" : badge.tone === "bad" ? "border-[#fecaca] bg-[#fef2f2] text-[#991b1b]" : "border-[#e7e5e4] bg-[#f5f5f4] text-[#57534e]"}`}>{badge.n}</span>
                      )}
                    </button>
                  );
                })}
              </nav>
              {dataTab && <MonthBar periods={periods} available={active?.run.periods.includes(period)?active.run.periods:run?.run.periods??[]} apply={selection=>{
                if(selection.length===1) return select(selection[0]);
                setPeriods(selection);setBucket("needs");setReviewQuery("");setError("");setReviewKey(k=>k+1);
              }} period={period} years={years} status={status} select={select} action={action} update={!multi && view && !complete && !busy ? openSetup : undefined}
                loadedData={!multi && view && complete && !busy ? {timestamp:importTime(lastImport),onAction:showData} : undefined} busy={!!busy}
                storageKey={"gst:reviewed:"+(scope.companyId||scope.companyGuid||scope.companyName)+(snapshot?":snapshot":"")} canMark={!multi && isAvailable(period)}/> }
              </div>
              {dataTab && !multi && view && !busy && !snapshot && !error && (!complete || staleSources.length>0) && <Alert tone="warn">
                {!complete && <>Missing sources · {missingSources.map(k=>SOURCE_LABEL[k]).join(", ")}. Complete the import. </>}
                {staleSources.length>0 && <>Updated since matching · {staleSources.map(k=>SOURCE_LABEL[k]).join(", ")}. <button className="underline" onClick={()=>showData("recalculate")}>Recalculate from saved data</button></>}
              </Alert>}
              {mode === "recalculate" ? (
                <Dialog open={setupOpen} onOpenChange={setSetupOpen}>
                  <DialogContent showClose={false} className="max-h-[85dvh] max-w-[420px] overflow-y-auto rounded-2xl border-stone-200 p-5">
                    <DialogTitle className="text-base font-semibold text-stone-900">Recalculate {periodLabel(period)}?</DialogTitle>
                    <DialogDescription className="mt-2 text-[13px] leading-5 text-stone-600">
                      Match saved invoices across this financial year. No Tally refresh or GST calls.
                    </DialogDescription>
                    <details className="mt-3 text-[13px]">
                      <summary className="cursor-pointer font-medium text-[#15614f]">Import dates for {periodLabel(period)}</summary>
                      <div className="mt-2">{sourceDates}</div>
                    </details>
                    {error && <div className="mt-3"><Alert tone="bad">{error}</Alert></div>}
                    {busy && <p className="mt-3 text-sm" role="status">{busy}</p>}
                    {snapshot && <p className="mt-3 text-xs text-stone-600">Recalculation is disabled in preview.</p>}
                    <div className="mt-4 flex justify-end gap-2">
                      <DialogClose className={btn}>{busy ? "Hide" : "Cancel"}</DialogClose>
                      <button className={btnPrimary} disabled={snapshot || !!busy || !chosen.length} onClick={()=>sync("recalculate")}>Recalculate</button>
                    </div>
                  </DialogContent>
                </Dialog>
              ) : (
              <Drawer open={setupOpen} title={drawerTitle+" · "+periodLabel(period)} onClose={()=>setSetupOpen(false)}>
                <div className="space-y-4 text-sm">
                  {mode==="sources" ? <p>Each date shows when we last imported that source. Changes made since then may be missing.</p>
                   : mode==="refresh" ? <p>Read {periodLabel(period)} purchases again from Tally, then match against saved GST returns.</p>
                   : <p>Only missing sources for {periodLabel(period)} will be requested.</p>}
                  {mode!=="sources" && <p>Matching includes saved Tally and GSTR-2B pairs from this financial year.</p>}
                  {mode==="refresh" && canReadNext && <label className="flex items-center gap-2">
                    <input type="checkbox" disabled={snapshot || !!busy} checked={readNext} onChange={e=>setReadNext(e.target.checked)} />
                    Check {periodLabel(nextPeriod)} in Tally for late bookings
                  </label>}
                  {sourceDates}
                  {mode==="sources" ? <p>Viewing saved data uses 0 GST calls.</p>
                    : !chosen.length ? <p>{availText(period)}</p>
                    : mode!=="import" ? <>
                      <b>GST calls · 0</b>
                      {snapshot ? <p>Read-only preview. Updates are disabled.</p>
                        : mode==="refresh" && tallyOffline && <p>Connect Tally to refresh purchases.</p>}
                      <div><button className={btnPrimary} disabled={snapshot || !!busy || (mode==="refresh" && tallyOffline)} onClick={()=>sync(mode)}>
                        Refresh and match
                      </button></div>
                    </> : <>
                    <b>Estimated GST calls · {missingCalls}</b>
                    {snapshot ? <p>Read-only preview. Updates are disabled.</p> : !gstOk && missingCalls>0 && <button className={btn} onClick={()=>{setSetupOpen(false);setTab("Connect");}}>Connect GST account</button>}
                    <div className="flex flex-wrap gap-2">
                      <button className={btnPrimary} disabled={snapshot || !!busy || (!gstOk && missingCalls>0) || (tallyOffline && !month?.books)} onClick={()=>sync("import")}>
                        {missingCalls || !month?.books ? "Import and match" : "Match saved data"}
                      </button>
                      {month?.books && <button className={btn} disabled={snapshot || !!busy || tallyOffline || !month.gstr2b} onClick={()=>sync("refresh")}>Re-read Tally · 0 GST calls</button>}
                    </div>
                  </>}
                  {busy && <p role="status">{busy} {pct}%</p>}
                  {error && <Alert tone="bad">{error}</Alert>}
                </div>
              </Drawer>
              )}


              {dataTab && !view && !(tab==="Suppliers" && run) && <div className="rounded-xl border bg-white px-5 py-10 text-center">
                <h2 className="font-semibold">{periodLabel(period)}</h2>
                <p className="mt-2 text-sm text-stone-600">{pastId ? (error ? "Saved results unavailable." : "Loading saved results…") : state === "Upcoming" ? availText(period)
                  : state === "Partial data" ? "Some data is already saved. Complete the import to compare invoices."
                  : state === "Ready to match" ? "Tally and GSTR-2B are saved. Check the sources before matching invoices."
                  : "Start reconciliation to compare Tally purchases with GST records. You can check the estimated GST calls before importing."}</p>
              </div>}
              {view && tab === "Overview" && <OverviewView onMonth={select} run={view} wholeRun={view === active} onRun={openSetup}
                skipped={view.run.periods.reduce((n, p) => n + (byPeriod.get(p)?.books?.skippedNoGstin ?? 0), 0)}
                onOpen={(id, gstin) => { setBucket(id ?? "needs"); setReviewQuery(gstin ?? ""); setTab("Review"); }} />}
              {view && tab === "Review" && <ReviewView key={periods.join()+":"+reviewKey} run={view} scope={scope} bucket={bucket} onBucket={setBucket} onChanged={refreshRun} onRun={openSetup} initialQuery={reviewQuery}
                onPreview={previewDecision} />}
              {run && tab === "Suppliers" && <SuppliersView key={periods.join()} periods={periods} active={active} latest={run} history={history} period={period} scope={scope} onCount={setDirectoryCount} onChanged={refreshRun} onPreview={previewDecision} />}
              {tab === "Connect" && <ConnectView scope={scope} />}
              {tab === "Settings" && <SettingsView scope={scope} />}
            </>
          )}
        </div>
      </div>
    </AppShell>
  );
}
