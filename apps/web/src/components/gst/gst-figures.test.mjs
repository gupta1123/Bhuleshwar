import {relatedReports} from "./invoice-review.ts";
import test from "node:test";
import assert from "node:assert/strict";
import {documentBreakdown, sourceFigures, monthlyItems, supplierTax} from "./gst-figures.ts";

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
  assert.equal(sourceFigures(run).return3B,null);
  assert.match(sourceFigures(run).returnIssue,/older result/);
  run.run.totals.filed[0].reportedNetIn3B=41;
  assert.match(sourceFigures(run).returnIssue,/differs/);
  run.run.totals.filed[0].reportedNetIn3B=40.99;
  assert.equal(sourceFigures(run).return3B.net,4099);
  run.run.totals.filed[0].reversedIn3B=null;
  assert.equal(sourceFigures(run).return3B,null);
});

test("a cross-year booking has one review owner and a separate reporting link",()=>{
  const row = {...item("inv",30), key:"a", period:"2027-01",bucket:"periodShift"};
  row.books={...row.books,period:"2027-01"};
  row.g2b={...row.g2b,period:"2026-12"};
  const dec = monthlyItems([row],["2026-12"]);
  assert.deepEqual(dec,[]);
  const links = relatedReports([row],dec,["2026-12"]);
  assert.deepEqual(links,[row]);
  assert.equal(documentBreakdown(links,"g2b").total,3000);
  assert.deepEqual(monthlyItems([row],["2027-01"]),[row]);
  assert.deepEqual(monthlyItems([row],["2026-12","2027-01"]),[row]);
});

test("context outside the run keeps its assigned review month",()=>{
  for (const period of ["2026-09","2026-12"]) {
    const row={key:"ctx",period:"2026-10",books:null,g2b:{period:"2026-10",laterBooking:{period}}};
    assert.deepEqual(monthlyItems([row],["2026-10"]),[row]);
    assert.deepEqual(monthlyItems([row],[period]),[]);
  }
});

test("duplicate vouchers use actual amounts and booking months, older results require recalculation",()=>{
  const row={...item("inv",100),bucket:"duplicate"};
  assert.equal(documentBreakdown([row],"books").incomplete,true);
  assert.equal(supplierTax(row,["2026-10"]),null);
  row.books.duplicateBookings=[item("inv",100,{period:"2026-10"}).books,item("inv",120,{period:"2026-11"}).books];
  assert.equal(documentBreakdown([row],"books").total,22000);
  assert.equal(supplierTax(row,["2026-10"]),10000);
  assert.equal(documentBreakdown([row],"books",["2026-11"]).total,12000);
});
