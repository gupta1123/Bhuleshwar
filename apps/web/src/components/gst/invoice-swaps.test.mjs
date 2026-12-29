import test from "node:test";
import assert from "node:assert/strict";
import {invoiceSwaps} from "./invoice-review.ts";
const doc=(n,x)=>({invoiceNo:String(n),period:"2026-10",invoiceDate:"2026-10-0"+x,itcAvailable:"Y",tax:{taxable:x*100,cgst:x*9,sgst:x*9,igst:0,cess:0}});
const row=(n,target)=>({invoiceNo:String(n),key:String(n),period:"2026-10",gstin:"27AZCPK1961H2ZD",matchType:"exact",bucket:"valueDiff",flags:[],docType:"inv",books:doc(n,n),g2b:doc(n,target)});
test("groups reciprocal swaps and longer closed cycles without altering sources",()=>{
 const input=[row(1,2),row(2,1),row(3,4),row(4,5),row(5,3)];
 const before=structuredClone(input);
 assert.deepEqual(invoiceSwaps(input).map(g=>g.map(i=>i.key)),[["1","2"],["3","5","4"]]);
 assert.deepEqual(input,before);
});
test("rejects ambiguous, incomplete and conflicting evidence",()=>{
 const a=row(1,2),b=row(2,1);
 for(const change of [{gstin:"other"},{period:"2026-11"},{flags:["rcm"]},{decision:{decision:"hold"}},{g2a:doc(2,3)},{docType:"crn"},{books:{...b.books,invoiceDate:"2026-10-30"}}])
   assert.equal(invoiceSwaps([a,{...b,...change}]).length,0);
 assert.equal(invoiceSwaps([a,b,row(3,1)]).length,0);
 assert.equal(invoiceSwaps([a]).length,0);
});
test("GST must agree per tax head after rounding",()=>{
 const a=row(1,2),b=row(2,1);
 b.g2b.tax.cgst+=0.12;b.g2b.tax.sgst+=0.12;
 assert.equal(invoiceSwaps([a,b]).length,1);
 b.g2b.tax.cgst+=1;b.g2b.tax.sgst-=1;
 assert.equal(invoiceSwaps([a,b]).length,0);
});
