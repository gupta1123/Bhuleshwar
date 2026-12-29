"use client";

import { createContext, useContext, useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { gstOnly } from '@autodealer/shared/lib/access';
import { useAccess } from '@/components/access/AccessProvider';
import { apiFetch } from '@/lib/api-client';
import { readPreferredTallyConnectionId } from '@/lib/tally-company-selection';
import { companyServerConnection, connectorMachineName, deriveTallyIndicator, heartbeatAge, INITIAL_TALLY_INDICATOR,
  freshConnections, statusSample, STATUS_TTL, type StatusSample, type ConnectionObservation, type IndicatorScope } from '@/lib/tally-status-state';

const Context = createContext(INITIAL_TALLY_INDICATOR);
export const useTallyIndicator = () => useContext(Context);

function selectedScope(): IndicatorScope {
  const connectionId = readPreferredTallyConnectionId();
  try {
    const company = JSON.parse(localStorage.getItem('kalika.bankStatements.selectedCompany.v1') || 'null');
    return { connectionId, companyName: company?.connectionId === connectionId ? company?.companyName : null };
  } catch { return { connectionId }; }
}

const Connections = createContext<ConnectionObservation[] | null>(null);
export const useTallyConnections = () => useContext(Connections);

export function TallyStatusProvider({children}: {children: React.ReactNode}) {
  const [value, setValue] = useState(INITIAL_TALLY_INDICATOR);
  const [rows, setRows] = useState<ConnectionObservation[] | null>(null);
  const {snapshot, enforcementRequired, loading} = useAccess();
  const restricted=gstOnly(snapshot);
  const identity = snapshot ? JSON.stringify([snapshot.organizationId, snapshot.member.user_id, snapshot.revision]) : null;
  const publicPage = /^\/(?:auth|login|signin|signup)(?:\/|$)/.test(usePathname());
  const blocked = publicPage || loading || (enforcementRequired && !identity);


  useEffect(() => {
    const key = 'bhuleshwar.tallyStatus.v3';
    const clearCache = () => { try { sessionStorage.removeItem(key); } catch {} };
    setRows(null);
    setValue(INITIAL_TALLY_INDICATOR);
    if (publicPage) clearCache();
    if (blocked) return;

    let active = true, generation = 0, pending = false;
    let sample: StatusSample | null = null;
    let received = 0, nextCheck = 0, latestStart = -Infinity;
    let scope = selectedScope();
    let controller: AbortController | undefined;

    function display() {
      if (!active) return;
      if (!sample) {
        if (!navigator.onLine) {
          setRows([]);
          setValue({status:'unavailable', companyName:null});
        }
        return;
      }
      const {connections, serverInstallationId: pin, serverDate} = sample;
      const age = Math.max(performance.now() - received, Date.now() - sample.receivedAt);
      const current = freshConnections(sample, age, navigator.onLine);
      setRows(prev => prev && current.length === prev.length && current.every((r,i) => r === prev[i]) ? prev : current);
      const connection = pin ? companyServerConnection(connections, pin) :
        scope.connectionId ? connections.find(c => c.id === scope.connectionId) :
        connections.length === 1 ? connections[0] : undefined;
      const indicator = deriveTallyIndicator(pin ? (connection ? [connection] : []) : connections,
        pin ? {connectionId:connection?.id ?? null} : scope, age, heartbeatAge(connection, serverDate) + age, navigator.onLine);
      indicator.machineName = pin ? connectorMachineName(pin) : undefined;
      setValue(prev => prev.status === indicator.status && prev.companyName === indicator.companyName &&
        prev.machineName === indicator.machineName ? prev : indicator);
    }

    function accept(connections: ConnectionObservation[], pin: string | null, date: string, started: number) {
      if (!active || started <= latestStart || !Number.isFinite(started)) return;
      const serverDate = Date.parse(date);
      if (!Array.isArray(connections) || !Number.isFinite(serverDate)) return;
      latestStart = started;
      received = performance.now();
      nextCheck = received + 15000;
      sample = statusSample(connections, pin, serverDate, Date.now());
      if (identity) {
        try { sessionStorage.setItem(key, JSON.stringify({identity, sample})); } catch {}
      }
      display();
    }

    async function refresh() {
      if (!active || pending || !navigator.onLine || document.visibilityState !== 'visible' || performance.now() < nextCheck) return;
      const version = generation, started = performance.now();
      pending = true;
      controller = new AbortController();
      try {
        const response = await apiFetch(restricted?'/api/tally/connections?purpose=gst-status':'/api/tally/connections', {cache:'no-store',
          signal:AbortSignal.any([controller.signal, AbortSignal.timeout(8000)])});
        if (!active || version !== generation || started <= latestStart) return;
        if (response.status === 401 || response.status === 403) {
          sample = null;
          clearCache();
        }
        if (!response.ok) throw new Error('Status unavailable');
        const payload = await response.json();
        if (version === generation) accept(payload.connections, payload.serverInstallationId ?? null,
          payload.observedAt || response.headers.get('date'), started);
      } catch {
        if (!active || version !== generation || started <= latestStart) return;
        nextCheck = performance.now() + 4000;
        // One timeout does not override an observation still inside its original validity window.
        if (sample) display();
        else { setRows([]); setValue({status:'unavailable',companyName:null}); }
      } finally {
        if (version === generation) pending = false;
      }
    }

    function invalidate() {
      generation++;
      controller?.abort();
      pending = false;
      latestStart = performance.now();
      nextCheck = 0;
      sample = null;
      clearCache();
      setRows(null);
      setValue(INITIAL_TALLY_INDICATOR);
      // The access provider may be switching users. The next tick runs after that transition.
    }
    function observed(event: Event) {
      const detail = (event as CustomEvent).detail;
      if (detail) accept(detail.connections, detail.serverInstallationId ?? null, detail.serverDate, detail.started);
    }
    function tick() {
      scope = selectedScope();
      display();
      void refresh();
    }
    function resume() { nextCheck = 0; tick(); }
    function storageChanged(event: StorageEvent) {
      if (!event.key || /auth-token|organization/i.test(event.key)) invalidate();
      else if (/tally|selectedCompany/i.test(event.key)) tick();
    }

    if (identity) {
      try {
        const cached = JSON.parse(sessionStorage.getItem(key) || 'null');
        const age = Date.now() - cached?.sample?.receivedAt;
        if (cached?.identity === identity && age >= 0 && age <= STATUS_TTL && Array.isArray(cached.sample.connections)) {
          sample = cached.sample;
          received = performance.now() - age;
          display();
        }
      } catch { clearCache(); }
    }
    const timer = window.setInterval(tick, 1000);
    window.addEventListener('focus', tick);
    window.addEventListener('online', resume);
    window.addEventListener('offline', display);
    window.addEventListener('storage', storageChanged);
    window.addEventListener('kalika:tally-status-invalidated', invalidate);
    window.addEventListener('kalika:tally-status-observed', observed);
    document.addEventListener('visibilitychange', tick);
    queueMicrotask(() => { if (active) tick(); });
    return () => {
      active = false;
      controller?.abort();
      clearInterval(timer);
      window.removeEventListener('focus', tick);
      window.removeEventListener('online', resume);
      window.removeEventListener('offline', display);
      window.removeEventListener('storage', storageChanged);
      window.removeEventListener('kalika:tally-status-invalidated', invalidate);
      window.removeEventListener('kalika:tally-status-observed', observed);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [blocked, publicPage, identity, restricted]);
  return <Context.Provider value={value}><Connections.Provider value={rows}>{children}</Connections.Provider></Context.Provider>;
}
