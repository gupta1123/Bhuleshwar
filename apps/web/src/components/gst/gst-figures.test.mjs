import {relatedReports} from "./invoice-review.ts";
import test from "node:test";
import assert from "node:assert/strict";
import {supplierDifference,gstMatchKind,supplierPosition,documentBreakdown, sourceFigures, monthlyItems, supplierTax} from "./gst-figures.ts";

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

test("rounding requires the same invoice, date, base and individually rounded components",()=>{
 const side={invoiceNo:"1",invoiceDate:"2026-10-01",tax:{cgst:0,sgst:0,cess:0,taxable:100,igst:18}};
 const row={docType:"inv",flags:[],books:side,g2b:{...side,tax:{...side.tax,igst:18.28}}};
 assert.equal(gstMatchKind(row),"Rounding");
 assert.equal(gstMatchKind({...row,g2b:side}),"Exact GST");
 assert.equal(gstMatchKind({...row,books:{...side,invoiceNo:"2"}}),"Other");
 assert.equal(gstMatchKind({...row,books:{...side,tax:{...side.tax,taxable:101}}}),"Other");
 assert.equal(gstMatchKind({...row,books:{...side,tax:{...side.tax,igst:19}}}),"Other");
});
test("supplier comparison preserves missing sides, timing, note signs and offsets",()=>{
 const a={...item("inv",50),period:"2026-10"};
 a.g2b={...a.books,period:"2026-11"};
 const note={...item("crn",10),period:"2026-10",g2b:null};
 const periods=["2026-10","2026-11"];
 assert.equal(supplierPosition([a,note],periods).gap,-1000);
 assert.equal(supplierPosition([a,note],[periods[0]]).gap,null);
 assert.equal(supplierPosition([a,note],[periods[1]]).reported,5000);
 assert.equal(supplierPosition([a],periods).gap,0);
});


test("supplier differences lead with the higher source and sort net contributions by size",()=>{
  const groups=new Map([["Months",{gap:26}],["Portal",{gap:-9310856}],["Books",{gap:785400}],["Matched",{gap:0}]]);
  const result=supplierDifference(groups,-8525430);
  assert.equal(result.net,8525430);
  assert.deepEqual(result.sections.map(s=>s.subtotal),[9310856,785426]);
  assert.deepEqual(result.sections.map(s=>[s.source,...s.entries.map(([k])=>k)]),[["GSTR-2B","Portal"],["Tally","Books","Months"]]);
  groups.delete("Portal");
  assert.deepEqual(supplierDifference(groups,785426).sections.map(s=>s.source),["Tally"]);
  assert.equal(supplierDifference(groups,null),null);
  assert.equal(supplierDifference(groups,785425),null);
});
test("show offsetting groups only if there is an actual contribution",()=>{
  const g=new Map([["a",{gap:0}]]);
  assert.equal(supplierDifference(g,0),null);
  g.set("b",{gap:5});g.set("c",{gap:-5});
  assert.equal(supplierDifference(g,0).sections.length,2);
});

test("large opposite contributions reconcile to the small M M Traders gap in paise",()=>{
  const rows=new Map([["No Tally link",{gap:-11512936}],["Confirm reference",{gap:-960}],
    ["Tally only",{gap:11513000}],["Invoice numbers differ",{gap:566}]]);
  const {sections,net}=supplierDifference(rows,-330);
  assert.deepEqual(sections.map(s=>s.subtotal),[11513896,11513566]);
  assert.equal(sections[0].subtotal-sections[1].subtotal,net);
});
