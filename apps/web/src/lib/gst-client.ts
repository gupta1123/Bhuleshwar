"use client";

import { apiFetch } from "@/lib/api-client";
import { chooseCompany, scopeKey, type CompanyStatus } from "./gst-company";
import { DEMO_SCOPE, demoGstCall, isGstDemo } from "@/lib/gst-demo";

export { isGstDemo };

export type GstScopeInput = { companyId?: string; connectionId: string; companyName: string; companyGuid?: string; financialYear?: string };

const preference = "bhuleshwar.gst.company.v1";

export function rememberCompany(scope: GstScopeInput) {
  if (scope.connectionId === "local-snapshot" || isGstDemo()) return;
  try { localStorage.setItem(preference, scopeKey(scope)); } catch { /* Storage may be disabled. */ }
}

export async function loadGstCompanies(signal: AbortSignal) {
  const preview = process.env.NODE_ENV === "development" && window.location.origin === "http://127.0.0.1:3026" &&
    new URLSearchParams(window.location.search).has("snapshot");
  if (preview || isGstDemo()) {
    const selected: GstScopeInput = preview ? { connectionId: "local-snapshot", companyName: "BSAPL - F.Y. 2025-2027" } : DEMO_SCOPE;
    return { choices: [selected], preview: true };
  }
  const response = await apiFetch("/api/tally/connections?purpose=gst", {cache:"no-store", signal});
  if (!response.ok) throw new Error("Company list unavailable");
  const payload = await response.json() as { connections?: CompanyStatus[]; scopes?: GstScopeInput[] };
  const choices = payload.scopes ?? (payload.connections ?? []).flatMap(c =>
    c.id && c.lastCompanyName ? [{ connectionId: c.id, companyName: c.lastCompanyName }] : []);
  return { choices, preview: false };
}

export function resolveGstScope(choices: GstScopeInput[], connections: CompanyStatus[], current?: GstScopeInput) {
  const statuses = new Map<string, CompanyStatus>();
  for (const row of connections) if (row.id) statuses.set(row.id, row);
  let saved = null;
  try { saved = localStorage.getItem(preference); } catch { /* No preference. */ }
  return chooseCompany(choices, statuses, saved, current);
}

export class GstApiError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message);
  }
}

// Every GST route takes the same workstation + company scope; GET sends it as a query string.
export async function gstCall<T = Record<string, unknown>>(
  method: "GET" | "POST",
  path: string,
  scope: GstScopeInput,
  params: Record<string, unknown> = {},
): Promise<T> {
  if (process.env.NODE_ENV === "development" && scope.connectionId === "local-snapshot") {
    if (method === "GET" && path === "/api/gst/reconcile") {
      const res = await fetch("http://127.0.0.1:3028/saved", { cache: "no-store", credentials: "omit" });
      if (!res.ok) throw new Error("Local snapshot unavailable");
      return withRunTolerance({result:await res.json()}) as T;
    }
    if (method === "GET" && path === "/api/gst/readiness") return { months: [] } as T;
    if (method === "GET" && path === "/api/gst/suppliers") return { suppliers: [] } as T;
    throw new Error("Read-only snapshot");
  }
  const merged = { ...scope, ...params };
  if (isGstDemo()) return (await demoGstCall(method, path, merged)) as T;
  let response: Response;
  if (method === "GET") {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(merged)) if (value !== undefined && value !== null) query.set(key, String(value));
    response = await apiFetch(`${path}?${query}`, { cache: "no-store" });
  } else {
    response = await apiFetch(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(merged) });
  }
  const json = await response.json().catch(() => ({}));
  if (!response.ok) throw new GstApiError(String(json.error || "GST request failed."), response.status, json.code);
  return withRunTolerance(json) as T;
}

// Carry the original matching rules with each record across month/supplier projections.
function withRunTolerance<T>(payload:T) {
  const result = (payload as {result?:GstRun})?.result;
  const tolerance = result?.run?.settings?.tolerance;
  if (tolerance && Array.isArray(result?.items)) {
    for (const item of result.items) item.tolerance = tolerance;
  }
  return payload;
}

export const inr = (value: unknown) => {
  const n = Number(value) || 0;
  const abs = Math.abs(n);
  return `${n < 0 ? "-" : ""}₹${abs.toLocaleString("en-IN", { minimumFractionDigits: Number.isInteger(abs) ? 0 : 2, maximumFractionDigits: 2 })}`;
};

// Lakh / crore shorthand for headline figures; full rupees stay in tables.
export const inrShort = (value: unknown) => {
  const n = Number(value) || 0;
  const abs = Math.abs(n);
  const sign = n < 0 ? "-" : "";
  if (abs >= 1e7) return sign + "₹" + (abs / 1e7).toFixed(2) + " Cr";
  if (abs >= 1e5) return sign + "₹" + (abs / 1e5).toFixed(2) + " L";
  return inr(n);
};

export function ago(iso?: string | null) {
  if (!iso) return "never";
  const minutes = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 1440) return `${Math.round(minutes / 60)} h ago`;
  return `${Math.round(minutes / 1440)} d ago`;
}

export function recentPeriods(count = 8) {
  const out: string[] = [];
  const now = new Date();
  for (let i = 0; i < count; i += 1) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    out.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`);
  }
  return out;
}

export const periodLabel = (period: string) => {
  const [y, m] = period.split("-");
  return new Date(Date.UTC(Number(y), Number(m) - 1, 1)).toLocaleString("en-IN", { month: "short", year: "numeric", timeZone: "UTC" });
};

export type GstMonth = {
  period: string;
  books: { fetchedAt: string; voucherCount: number; skippedNoGstin?: number } | null;
  gstr2b: { fetchedAt: string; isFinal: boolean } | null;
  gstr2a: { fetchedAt: string; isFinal: boolean } | null;
  gstr3b: { fetchedAt: string; isFinal: boolean } | null;
};

export type GstTax = { taxable: number; cgst: number; sgst: number; igst: number; cess: number; total: number };
// "2026-09-06" or "06-09-2026" -> "06 Sep 2026". Anything else is shown as it came.
export function fmtDate(value: string | null | undefined) {
  const s = String(value ?? "");
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  const dmy = /^(\d{2})-(\d{2})-(\d{4})$/.exec(s);
  const [y, mo, d] = iso ? [iso[1], iso[2], iso[3]] : dmy ? [dmy[3], dmy[2], dmy[1]] : [];
  const month = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][Number(mo) - 1];
  return y && month ? `${d} ${month} ${y}` : s;
}

export type GstSide = { duplicateBookings?: NonNullable<GstSide>[]; raw?: { narration?: string; partyAmount?:number; taxableValueVerified?:boolean; grandTotal?:number|null; voucherDate?: string; baseReview?: {purchaseBase:number;costs:number[];candidate:number;reason:string} };
  baseEvidence?: "split"|"rounding"; skippedBooking?: {period:string;voucherNumber:string;partyName:string};
  relatedNotes?: {number:string;period:string;gst:number}[]; laterBooking?: GstSide; period?: string; rcm?: boolean; itcAvailable?: string; invoiceNo: string; invoiceDate: string; voucherNumber?: string; supplierName?: string; tax: GstTax } | null;
export type GstDecision = { pairedWith?:string; decision: string; note: string | null; decided_by_name: string | null; decided_at: string } | null;

type MatchTolerance = {amount:number;percent:number};
export type GstItem = {
  displaySupplierName?: string;
  previewSwap?:"confirmed"|"tally"|"supplier"|"separate";
  pairKey?:string;
  tolerance?:MatchTolerance;
  key: string; period: string; gstin: string; invoiceNo: string; invoiceDate: string; docType: string;
  bucket: string; flags: string[]; reason: string; matchType: string | null; atRisk: number;
  books: GstSide; g2b: GstSide; g2a: GstSide; decision: GstDecision;
};

export type GstSupplierRow = { gstin: string; name: string; invoices: number; exceptions: number; claimed: number; available: number; atRisk: number; filer: string };

export type GstRun = {
  relatedItems?: GstItem[];
  bookItems?: GstItem[]; portalItems?: GstItem[];
  run: { settings?: { tolerance?: MatchTolerance }; id: string; createdAt: string; gstin: string; periods: string[]; booksAsOf: string | null; dataVersions: Record<string, string>;
    totals: {
      summary: Record<string, number | string>;
      movement: { resolved: number; opened: number; stillOpen: number; reopened: number; hasPrior: boolean };
      buckets: { id: string; label: string; count: number }[];
      filed: { period: string; declaredIn3B: number | null; perBooks: number; delta: number | null; reversedIn3B: number | null; reportedNetIn3B?: number | null }[];
      suppliers: GstSupplierRow[];
    } };
  items: GstItem[];
};

export const BUCKET_STYLE: Record<string, string> = {
  matched: "border-emerald-200 bg-emerald-50 text-emerald-800",
  valueDiff: "border-amber-200 bg-amber-50 text-amber-800",
  booksOnly: "border-rose-200 bg-rose-50 text-rose-800",
  portalOnly: "border-blue-200 bg-blue-50 text-blue-800",
  ineligible: "border-rose-200 bg-rose-50 text-rose-800",
  rule37A: "border-rose-200 bg-rose-50 text-rose-800",
  reopened: "border-rose-200 bg-rose-50 text-rose-800",
  periodShift: "border-slate-200 bg-slate-50 text-slate-700",
  duplicate: "border-rose-200 bg-rose-50 text-rose-800",
};

export const DECISION_LABEL: Record<string, string> = {
  hold: "On hold", chase_supplier: "Chasing supplier", accept: "Accepted", reject: "Rejected", book_it: "Will book it", reopen: "Reopened",
};
