import test from "node:test";
import assert from "node:assert/strict";
import { withSupplierNames, supplierName, supplierSource, supplierDirectory, requiredRuns } from "./gst-suppliers.ts";
const oct="2026-10", nov="2026-11";
const row={gstin:"X",key:"X-invoice",period:oct,books:{period:oct},g2a:{period:nov},g2b:{period:nov}};
const run=(id,periods,items)=>({run:{id,periods,totals:{suppliers:[]}},items});
const data=run("a",[oct,nov],[row]);
test("booking and reporting months both include the supplier, with separate sources",()=>{
  const views=[oct,nov,undefined].map(m=>supplierDirectory([data],m));
  assert.deepEqual(views.map(d=>[d.rows.length,d.tally,d.portal,d.both]),[[1,1,0,0],[1,0,1,0],[1,1,1,1]]);
  assert.equal(views[1].rows[0].items[0].books.period,oct);
  assert.equal(views[2].rows[0].items.length,1);
});
test("2A-only suppliers count once and later bookings do not inflate Tally",()=>{
  const result=supplierDirectory([run("b",[nov],[
    {...row,books:null,g2b:null},{...row,key:"two",books:null,g2b:{period:nov,laterBooking:{period:"2026-12"}}}
  ])],nov);
  assert.deepEqual([result.rows.length,result.portal,result.tally,result.rows[0].items.length],[1,1,0,2]);
});
test("newest saved month replaces older runs including when empty",()=>{
  const newer=run("b",[oct],[]);
  assert.equal(supplierDirectory([newer,data]).tally,0);
  assert.equal(supplierDirectory([newer,data]).portal,1);
  assert.deepEqual(requiredRuns([newer.run,data.run,{id:"old",periods:[nov]}]).map(r=>r.id),["b","a"]);
});

test("source filters partition GSTINs for the selected months",()=>{
  const sample=run("all",[oct,nov],[row,{...row,gstin:"Y",g2a:null,g2b:null},{...row,gstin:"Z",books:null,g2b:null}]);
  for(const period of [oct,nov,undefined]){
    const d=supplierDirectory([sample],period);
    const counts=["both","books","portal"].map(key=>d.rows.filter(r=>supplierSource(r)===key).length);
    assert.deepEqual(counts,[d.both,d.tally-d.both,d.portal-d.both]);
    assert.equal(counts.reduce((a,b)=>a+b),d.rows.length);
    assert.equal(supplierSource(d.rows[0]),period===oct?"books":period===nov?"portal":"both");
  }
});

test("a duplicate voucher in another booking month keeps its supplier visible",()=>{
 const item={...row,books:{period:oct,duplicateBookings:[{period:oct},{period:nov}]},g2a:null,g2b:null};
 const result=supplierDirectory([run("dup",[oct,nov],[item])],nov);
 assert.equal(result.tally,1);
 assert.equal(result.rows[0].items.length,1);
});
test("a custom selection counts a cross-month invoice once and excludes other months",()=>{
  const dec="2026-12";
  const other={...row,key:"y",gstin:"Y",period:dec,books:{period:dec},g2a:null,g2b:null};
  const directory=supplierDirectory([run("abc",[oct,nov,dec],[row,other])],[oct,nov]);
  assert.deepEqual(directory.periods,[oct,nov]);
  assert.deepEqual([directory.rows.length,directory.both,directory.rows[0].items.length],[1,1,1]);
});

test("2A-only invoices use a prior month's exact GSTIN name without changing source evidence",()=>{
  const gstin="27IEYPP1857L1ZA";
  const raw={gstin,period:nov,key:"31",g2a:{period:nov,supplierName:gstin}};
  const earlier={gstin,period:oct,key:"23",g2b:{period:oct,supplierName:"Saved name"}};
  const resolved=withSupplierNames(run("a",[oct,nov],[raw,earlier,{...raw,gstin:"",key:"other"}]));
  assert.equal(supplierName(resolved.items[0]),"Saved name");
  assert.equal(resolved.items[0].g2a.supplierName,gstin);
  assert.equal(supplierName(raw),"");
  assert.equal(supplierName(resolved.items[2]),"");
  assert.equal(supplierDirectory([resolved],nov).rows[0].name,"Saved name");
});
test("fallback stays within buyer and respects an invoice's own name",()=>{
  const gstin="27IEYPP1857L1ZA";
  const saved=run("s",[nov],[]);
  saved.run.gstin="buyer";
  saved.run.totals.suppliers=[{gstin,name:"From summary"}];
  const old=run("o",[oct],[{gstin,g2a:{supplierName:gstin}},{gstin,books:{supplierName:"Existing"}}]);
  old.run.gstin="buyer";
  assert.equal(supplierName(withSupplierNames(old,saved).items[1]),"Existing");
  old.items.pop();
  assert.equal(supplierName(withSupplierNames(old,saved).items[0]),"From summary");
  old.run.gstin="other";
  assert.equal(supplierName(withSupplierNames(old,saved).items[0]),"");
});
