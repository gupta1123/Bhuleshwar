import type { GstRun, GstItem } from "@/lib/gst-client";

const normalize = (value?:string) => value?.trim().toUpperCase() ?? "";
function usableName(name?:string) {
  const text = name?.trim() ?? "";
  return /^(?:—|-|[0-9]{2}[A-Z0-9]{13})$/i.test(text) ? "" : text;
}

export function supplierName(item:GstItem) {
  return usableName(item.books?.supplierName) || usableName(item.g2b?.supplierName)
    || usableName(item.g2a?.supplierName) || usableName(item.displaySupplierName);
}

// Resolve before selecting months. Leave source evidence and matching keys untouched.
export function withSupplierNames(run:GstRun, latest?:GstRun|null):GstRun {
  const names = new Map<string,string>();
  const buyer = normalize(run.run.gstin);
  const runs = latest && latest !== run && buyer && buyer === normalize(latest.run.gstin)
    ? [run,latest] : [run];
  for (const source of runs) {
    for (const item of source.items) {
      const id = normalize(item.gstin);
      const name = supplierName(item);
      if (id && name && !names.has(id)) names.set(id,name);
    }
    for (const row of source.run.totals.suppliers) {
      const id = normalize(row.gstin);
      const name = usableName(row.name);
      if (id && name && !names.has(id)) names.set(id,name);
    }
  }
  const resolve = (item:GstItem) => {
    const name = names.get(normalize(item.gstin));
    return name && !supplierName(item) ? {...item,displaySupplierName:name} : item;
  };
  return {...run,items:run.items.map(resolve),relatedItems:run.relatedItems?.map(resolve)};
}

export type SupplierSource = "both" | "books" | "portal";
export type SupplierRecord = {
  gstin: string; name: string; items: GstItem[]; books: GstItem[]; portal: GstItem[];
};

export function supplierSource(row:SupplierRecord):SupplierSource {
  return row.books.length ? (row.portal.length ? "both" : "books") : "portal";
}

export function supplierDirectory(runs: GstRun[], month?: string|string[]) {
  // Newest run owns each month, including a month that now has no documents.
  const owners = new Map<string,string>();
  const suppliers = new Map<string,SupplierRecord>();
  const seen = new Map<string,Set<string>>();
  for (const run of runs) {
    for (const p of run.run.periods) {
      if ((!month || (Array.isArray(month)?month.includes(p):month===p)) && !owners.has(p)) owners.set(p, run.run.id);
    }
    const names = new Map(run.run.totals.suppliers.map(s => [s.gstin,s.name]));
    for (const item of run.items) {
      const inRange = (side: GstItem["books"]) => !!side && owners.get(side.period || item.period) === run.run.id;
      const books = item.books?.duplicateBookings?.some(inRange) ?? inRange(item.books);
      const portal = inRange(item.g2b) || inRange(item.g2a);
      const gstin = item.gstin?.trim().toUpperCase();
      if (!gstin || (!books && !portal)) continue;
      let row = suppliers.get(gstin);
      if (!row) {
        row = {gstin,name:"",items:[],books:[],portal:[]};
        suppliers.set(gstin,row);
        seen.set(gstin,new Set());
      }
      if (!row.name) row.name = usableName(names.get(item.gstin)) || supplierName(item);
      // Keep full evidence in the detail panel, but count tax only in the booking month.
      if (books) row.books.push(item);
      if (portal) row.portal.push(item);
      if (!seen.get(gstin)!.has(item.key)) {
        row.items.push(item);
        seen.get(gstin)!.add(item.key);
      }
    }
  }
  const rows = [...suppliers.values()];
  return { rows, periods: [...owners.keys()].sort(),
    tally: rows.filter(r => r.books.length).length,
    portal: rows.filter(r => r.portal.length).length,
    both: rows.filter(r => r.books.length && r.portal.length).length };
}

export function requiredRuns(history: {id:string;periods:string[]}[]) {
  const covered = new Set<string>();
  return history.filter(run => {
    const needed = run.periods.some(p => !covered.has(p));
    run.periods.forEach(p => covered.add(p));
    return needed;
  });
}
