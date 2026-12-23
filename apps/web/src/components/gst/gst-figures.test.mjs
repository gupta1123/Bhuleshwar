import test from "node:test";
import assert from "node:assert/strict";
import {documentBreakdown, sourceFigures, monthlyItems} from "./gst-figures.ts";

function item(docType, igst, extra = {}) {
  const side = {tax:{igst}, ...extra};
  return {docType, books:side, g2b:side};
}

test("tax is counted once in paise and credit notes always reduce it", ()=>{
  const rows = [item("inv",10.11),item("dbn",2.22),item("crn",1.21),item("crn",-1.12)];
  for (const source of ["books","g2b"]) assert.equal(documentBreakdown(rows,source).total,1000);
});

test("reverse charge, unavailable credit and other records stay separate", ()=>{
  const rows = [item("inv",10),item("crn",2,{rcm:true}),item("inv",3,{itcAvailable:"N"}),
    item("inv",4,{rcm:true,itcAvailable:"N"}),item("imp",5),{g2a:{tax:{igst:1}}}];
  const {groups,total} = documentBreakdown(rows,"g2b");
  assert.equal(total,1000);
  assert.deepEqual(groups.map(g=>[g.key,g.amount]),[["invoice",1000],["rcm",200],["unavailable",300],["other",500]]);
});

test("portal month is independent of booking month and missing 3B is not zero", ()=>{
  const run = {items:[item("inv",30)],portalItems:[item("inv",40)],run:{periods:["2026-11"],totals:{filed:[]}}};
  const result = sourceFigures(run);
  assert.equal(result.books.total,3000);
  assert.equal(result.portal.total,4000);
  assert.equal(result.return3B,null);
  run.run.totals.filed.push({period:"2026-11",declaredIn3B:45.11,reversedIn3B:4.12});
  assert.equal(sourceFigures(run).return3B.net,4099);
});

test("a December booking stays visible in November after both returns arrive",()=>{
  const row = {...item("inv",30,{invoiceDate:"2026-11-30"}), period:"2026-12",bucket:"periodShift"};
  row.books={...row.books,period:"2026-12"};
  row.g2b={...row.g2b,period:"2026-11"};
  const nov = monthlyItems([row],["2026-11"]);
  assert.equal(nov[0].g2b.laterBooking.period,"2026-12");
  assert.equal(documentBreakdown(nov,"books").total,0);
  assert.equal(documentBreakdown(nov,"g2b").total,3000);
  assert.deepEqual(monthlyItems([row],["2026-11","2026-12"]),[row]);
});
