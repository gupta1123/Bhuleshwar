import type { GstScopeInput } from "./gst-client";

export type CompanyStatus = {
  id?: string; lastCompanyName?: string | null; bridgeConnected?: boolean;
  tallyReachable?: boolean; companyLoaded?: boolean;
};

export function scopeKey(s: GstScopeInput) {
  return JSON.stringify([s.companyId || s.connectionId, s.companyGuid || s.companyName, s.financialYear || ""]);
}

export function chooseCompany(options: GstScopeInput[], statuses: Map<string, CompanyStatus>, saved: string | null, current?: GstScopeInput) {
  const choices = Array.from(new Map(options.map(s => [scopeKey(s), s])).values());
  const active = choices.filter(s => {
    const status = statuses.get(s.connectionId);
    return status?.bridgeConnected && status.tallyReachable && status.companyLoaded &&
      status.lastCompanyName === s.companyName;
  });
  // Never change companies underneath an open reconciliation or a manual choice.
  const selected = current
    ? choices.find(s => scopeKey(s) === scopeKey(current))
    : active.length === 1 ? active[0]
    : active.length > 1 ? undefined
    : choices.find(s => scopeKey(s) === saved) ?? (choices.length === 1 ? choices[0] : undefined);
  return { choices, selected, offline: !selected || !active.includes(selected) };
}

