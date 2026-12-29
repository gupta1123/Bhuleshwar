import test from "node:test";
import assert from "node:assert/strict";
import {supplierActions,rateSource,portalRates,rateConflict,needsReview,issueTypes,invoiceValue,possibleReferences, relatedReports, gstMagnitude, reviewQueue, uncertainBase} from "./invoice-review.ts";
test("supplier review actions exclude other periods, holds and decisions",()=>{
 const a={period:"2026-10",bucket:"periodShift"};
 const b={...a,period:"2026-11"};
 const items=[a,b,...["hold","accept","reject"].map(decision=>({...a,decision:{decision}}))];
 assert.deepEqual(supplierActions(items,[a.period]),[a]);
 assert.deepEqual(supplierActions(items,[b.period]),[b]);
 assert.deepEqual(supplierActions(items,[a.period,b.period]),[a,b]);
});
test("unknown expense and GST tolerances are independent",()=>{
 const books={...side(202),raw:{baseReview:{},partyAmount:8500}};
 const i={bucket:"valueDiff",flags:[],books,g2b:side(202.38,8095)};
 assert.deepEqual(issueTypes(i),["Unverified taxable base"]);
 assert.ok(issueTypes({...i,tolerance:{amount:.25,percent:0}}).includes("Amount mismatch"));
 assert.ok(!issueTypes({...i,tolerance:{amount:0,percent:1}}).includes("Amount mismatch"));
 assert.equal(invoiceValue(i),-1);
 const diesel={...side(0),raw:{taxableValueVerified:false,partyAmount:5600}};
 assert.equal(uncertainBase(diesel),true);
 assert.equal(uncertainBase({...diesel,baseEvidence:"split"}),false);
 assert.equal(uncertainBase({...side(0),raw:{grandTotal:0}}),true);
 assert.equal(uncertainBase({...side(0),raw:{taxableValueVerified:true,partyAmount:5600}}),false);
 assert.deepEqual(issueTypes({...i,bucket:"booksOnly",books:diesel,g2b:null}),["No GST recorded","Unverified taxable base"]);
 const g2a={raw:{itms:[{itm_det:{rt:5,txval:8095}}]}};
 assert.equal(rateSource({...i,g2a}).name,"GSTR-2A");
 assert.equal(rateSource({...i,g2a,g2b:g2a}).name,"GSTR-2B");
});
const side = (cgst,taxable=0)=>({tax:{cgst,sgst:cgst,igst:0,cess:0,taxable}});
test("a zero import with GST is unverified and the GST difference remains measurable",()=>{
  const books=side(625);
  assert.equal(uncertainBase(books),true);
  assert.equal(uncertainBase(side(0)),false);
  assert.equal(uncertainBase(side(625,6946)),false);
  assert.equal(gstMagnitude({books,g2b:side(625.14,7171)},"gap"),28);
  assert.equal(gstMagnitude({books},"gap"),-1);
  assert.equal(gstMagnitude({books:side(2130),g2b:side(2129.4),bucket:"valueDiff"},"priority"),120);
  assert.equal(gstMagnitude({g2b:{...side(625),laterBooking:books}},"tally"),125000);
});
test("open queues separate timing, reverse charge, holds and completed work",()=>{
  const row={bucket:"portalOnly",g2b:{rcm:true}};
  assert.equal(reviewQueue(row),"rcm");
  assert.equal(reviewQueue({...row,bucket:"periodShift"}),"timing");
  assert.equal(reviewQueue({...row,bucket:"booksOnly"}),"check");
  for(const [decision,q] of [["hold","hold"],["accept","done"],["reject","done"],["reopen","rcm"]])
    assert.equal(reviewQueue({...row,decision:{decision}}),q);
  assert.equal(reviewQueue({bucket:"matched",decision:{decision:"hold"}}),"matched");
});
test("include earlier bookings once as context, outside the monthly totals",()=>{
  const nov={period:"2026-11"};
  const a={key:"a",g2b:nov},b={key:"b",g2a:nov},c={key:"c",g2b:nov};
  assert.deepEqual(relatedReports([a,b,c,{key:"d",g2b:{period:"2026-10"}}],[{...c}],["2026-11"]),[a,b]);
});


test("reference hints are mutual, unique and do not rewrite matches",()=>{
  const meta={gstin:"supplier",flags:[],docType:"inv"};
  const books={...side(172973,1921920),invoiceDate:"2026-11-22",invoiceNo:"VI26Y-05364"};
  const g2b={...side(172972.8,1921920),invoiceDate:books.invoiceDate,invoiceNo:"VI26Y-05634"};
  const a={...meta,books,bucket:"booksOnly"},b={...meta,g2b,bucket:"portalOnly"};
  const links=possibleReferences([a,b]);
  assert.equal(links.get(a),b);
  assert.equal(links.get(b),a);
  assert.equal(a.g2b,undefined);
  assert.equal(possibleReferences([a,b,{...b}]).size,0);
  for(const change of [{gstin:"other"},{docType:"crn"},{g2b:{...g2b,rcm:true}},{g2b:{...g2b,invoiceDate:"other"}}])
    assert.equal(possibleReferences([a,{...b,...change}]).size,0);
});

test("held and reviewed invoices leave the needs review list",()=>{
  const i={bucket:"valueDiff"};
  for (const decision of ["hold","accept","reject"]) assert.equal(needsReview({...i,decision:{decision}}),false);
  assert.equal(needsReview({...i,decision:{decision:"reopen"}}),true);
  assert.equal(needsReview({bucket:"matched"}),false);
});
test("a reciprocal swap is discoverable by amount, date and number",()=>{
  const row={bucket:"valueDiff",docType:"inv",gstin:"seller",flags:[]};
  const x={...side(447,4968),invoiceDate:"2026-10-17",invoiceNo:"07"};
  const y={...side(540,6000),invoiceDate:"2026-10-19",invoiceNo:"10"};
  const a={...row,books:x,g2b:{...y,invoiceNo:"7"}};
  const b={...row,books:y,g2b:{...x,invoiceNo:"10"}};
  assert.equal(possibleReferences([a,b]).get(a),b);
  assert.equal(possibleReferences([a,b,{...b}]).size,0);
  assert.deepEqual(issueTypes(a,true),["Check invoice no.","Possible swap","Date mismatch","Amount mismatch"]);
  assert.equal(invoiceValue(a),586200);
  assert.equal(gstMagnitude(a,"gap"),18600);
  assert.equal(invoiceValue({...a,books:side(447)}),-1);
});

test('malformed GSTINs and credit notes are hints only, never competing with skipped vouchers',()=>{
  const x={...side(20,100),invoiceDate:"2026-11-01",invoiceNo:"543"};
  const a={bucket:"booksOnly",books:x,flags:[],docType:"inv",gstin:"27AAACI8271N1Z"};
  const b={bucket:"portalOnly",g2b:x,flags:[],docType:"inv",gstin:a.gstin+"2"};
  assert.equal(possibleReferences([a,b]).get(a),b);
  assert.ok(issueTypes(b,a).includes("Check GSTIN"));
  assert.equal(possibleReferences([a,{...b,g2b:{...x,skippedBooking:{}}}]).size,0);
  const c={...a,docType:"crn",gstin:b.gstin};
  const d={...b,docType:"crn",g2b:{...x,invoiceNo:"CN/1",invoiceDate:"2026-11-30"}};
  assert.equal(possibleReferences([c,d]).get(c),d);
  assert.ok(issueTypes(c,d).includes("Credit / debit notes"));
  assert.equal(possibleReferences([c,d,{...d}]).size,0);
});

test("reference leads allow one rupee per head, reject competing near matches",()=>{
  const meta={gstin:"supplier",flags:[],docType:"inv"};
  const books={...side(2154,23941),invoiceDate:"2026-10-01",invoiceNo:"CR75"};
  const a={...meta,books,bucket:"booksOnly"};
  const b={...meta,g2b:{...books,...side(2154.6,23940),invoiceNo:"CR74"},bucket:"portalOnly"};
  assert.equal(possibleReferences([a,b]).get(a),b);
  assert.equal(possibleReferences([a,b,{...b,g2b:{...b.g2b,...side(2154,23941)}}]).size,0);
  assert.equal(possibleReferences([a,{...b,g2b:{...b.g2b,...side(2154,23939.99)}}]).size,0);
});
test("compare explicit GST ledger labels only with a single portal rate",()=>{
  const portal={raw:{itms:[{itm_det:{rt:5,txval:8095}}]}};
  assert.deepEqual(portalRates(portal),[{rate:5,base:8095}]);
  const lines=[{ledger:"Input CGST - @9%"}];
  assert.ok(rateConflict(portal,lines));
  assert.ok(!rateConflict(portal,[{ledger:"Input SGST @2.5%"}]));
  assert.ok(!rateConflict(null,lines));
  assert.ok(!rateConflict({raw:{itms:[...portal.raw.itms,...portal.raw.itms]}},lines));
});
