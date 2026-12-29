import test from "node:test";
import assert from "node:assert/strict";
import {issueMenu,supplierActions,rateSource,portalRates,rateConflict,needsReview,issueTypes,invoiceValue,possibleReferences, relatedReports, gstMagnitude, reviewQueue, uncertainBase} from "./invoice-review.ts";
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

import {timingOnly,timingSummary} from "./invoice-review.ts";
test("supplier timing summary respects the year boundary, adjacent bookings and mixed directions",()=>{
 const row={g2b:{period:"2026-12",laterBooking:{period:"2027-01"}}};
 const earlier={books:{period:"2026-11"},g2b:{period:"2026-12"}};
 assert.match(timingSummary([row],["2026-12"]),/one month after.*1 outside/);
 assert.match(timingSummary([earlier],["2026-12"]),/one month before/);
 assert.equal(timingSummary([row,earlier],["2026-11","2026-12","2027-01"]),"Tally and GSTR-2B show different months.");
});
test("compact month comparison only for verified timing-only matches",()=>{
 const book={period:"2026-09",invoiceNo:"2950",invoiceDate:"2026-09-06",tax:{taxable:1783372,cgst:0,sgst:0,igst:321007,cess:0}};
 const portal={...book,period:"2026-10",itcAvailable:"Y",tax:{...book.tax,igst:321006.96},laterBooking:book};
 const i={bucket:"periodShift",gstin:"22AAHCS7999A1Z5",docType:"inv",matchType:"exact",flags:[],g2b:portal};
 assert.equal(timingOnly(i),true);
 for(const change of [{itcAvailable:"N"},{invoiceDate:"2026-09-08"},{tax:{...book.tax,igst:321010}},
   {laterBooking:{...book,raw:{taxableValueVerified:false}}},{laterBooking:{...book,period:portal.period}}])
   assert.equal(timingOnly({...i,g2b:{...portal,...change}}),false);
 assert.equal(timingOnly({...i,flags:["amended"]}),false);
});
import {referenceDiff} from './invoice-review.ts';
test('reference comparison keeps the original numbers and isolates differences',()=>{
 for(const [a,b,title,marks] of [
 ['VI26Y-05364','VI26Y-05634','Possible digit swap',['36','63']],
 ['SSS26-27/64','64','Prefix missing in GSTR-2B',['SSS26-27/']],
 ['881','JK/26-27/881','Prefix missing in Tally',['JK/26-27/']],
 ['NOV01668','NOV1668','Extra leading zero',['0']],
 ['262706600221','262706000221','One digit differs',['6','0']],
 ['NOV01654/2627','NOV1654A2627','Invoice numbers differ',['0','/','A']]]){
 const d=referenceDiff(a,b);
 assert.equal(d.title,title);
 assert.equal(d.left.join(''),a);assert.equal(d.right.join(''),b);
 assert.deepEqual([d.left,d.right].flatMap(parts=>parts.filter((v,i)=>v && i%2)),marks);
 }
});

import {recordCounts} from "./invoice-review.ts";
test("overview and invoice filters partition records after decisions",()=>{
 const rows=[{bucket:"matched"},{bucket:"booksOnly"},{bucket:"portalOnly",g2b:{rcm:true}},
   {bucket:"periodShift"},{bucket:"periodShift",decision:{decision:"hold"}},
   {bucket:"booksOnly",decision:{decision:"accept"}}];
 const counts=recordCounts(rows);
 assert.deepEqual(counts,{all:6,matched:1,needs:3,check:1,rcm:1,timing:1,hold:1,done:1});
 assert.equal(counts.needs,rows.filter(needsReview).length);
 assert.equal(counts.all,counts.matched+counts.needs+counts.hold+counts.done);
});

test("Invoices offers Overview categories before any selection and avoids duplicate flags",()=>{
 const scope=[{bucket:"booksOnly"},{bucket:"portalOnly",g2b:{rcm:true}},{bucket:"periodShift"}];
 const issues=new Map([[scope[0],["Check invoice no."]],[scope[1],["Reverse charge"]],[scope[2],["Different month"]]]);
 const matches=(row,id)=>id.startsWith("status:") ? issues.get(row).includes(id.slice(7))
   : id==="cross" ? row===scope[2] : id==="g:chase" ? row===scope[0] : reviewQueue(row)===id;
 const ids=()=>issueMenu(scope,issues,true,matches).flatMap(group=>group.options.map(([id])=>id));
 assert.deepEqual(ids(),["check","rcm","timing","status:Check invoice no.","g:chase","cross"]);
 issues.get(scope[0]).push("Reverse charge");
 assert.ok(ids().includes("status:Reverse charge"));
});

import {extra2A,comparisonSides} from "./invoice-review.ts";
test("2A-only and divergent statements are visible, identical statements are collapsed",()=>{
 const a={...side(2871.54,31906),invoiceNo:"31",period:"2026-11"};
 assert.equal(extra2A(a,null),true);
 assert.equal(extra2A(a,{...a}),false);
 assert.equal(extra2A(null,a),false);
 for(const change of [{invoiceNo:"36"},{period:"2026-10"},{rcm:true},side(2871.55,31906)])
   assert.equal(extra2A(a,{...a,...change}),true);
});
test("paired filters and sorting use the displayed amounts from either entry",()=>{
 const a={books:side(172973,1921920)}, b={g2b:side(172972.8,1921920)};
 for (const [row,other] of [[a,b],[b,a]]){
   assert.equal(gstMagnitude(row,"gap",1,other),40);
   assert.equal(gstMagnitude(row,"portal",1,other),34594560);
   assert.equal(comparisonSides(row,other).books,a.books);
   assert.equal(invoiceValue(row,other),invoiceValue(a));
 }
});
test("timing plus a material amount issue is a discrepancy with both filters",()=>{
 const i={bucket:"periodShift",flags:[],books:{...side(855),period:"2026-10"},g2b:{...side(869.49,9661.01),period:"2026-11"}};
 assert.equal(reviewQueue(i),"check");
 assert.deepEqual(issueTypes(i).sort(),["Amount mismatch","Different month","Unverified taxable base"]);
});
