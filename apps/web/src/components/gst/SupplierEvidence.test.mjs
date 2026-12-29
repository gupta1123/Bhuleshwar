import {rateConflict,rateSource} from "./invoice-review.ts";
import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createRequire} from "node:module";
import React from "react";
import {renderToStaticMarkup} from "react-dom/server";
import ts from "typescript";
const require=createRequire(import.meta.url);
const source=readFileSync(new URL("./SupplierEvidence.tsx", import.meta.url),"utf8");
const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022}}).outputText;
const item={key:"abc",books:{invoiceNo:"1783",supplierName:"Supplier",invoiceDate:"2026-11-02"}};
const sample={invoice:"1783",dateFrom:"2026-04-01",dateTo:"2026-12-23",entries:[
  {date:"2026-11-07",type:"Payment",number:"P5",kind:"Agst Ref",amount:-250}
],voucherLines:[{ledger:"Insurance",amount:30}]};
function render(props={},result) {
  const exports={};
  const mocks={
    "./invoice-review":{rateConflict,rateSource},
    "react":{...React,useState:(initial)=>React.useState(initial===undefined?result:initial)},
    "@/lib/gst-client":{isGstDemo:()=>false,inr:n=>"₹"+n,fmtDate:x=>x},
    "@/lib/api-client":{}, "./gst-ui":{btn:"button"}
  };
  new Function("exports","require",js)(exports,k=>mocks[k]??require(k));
  return renderToStaticMarkup(React.createElement(exports.SupplierEvidence,{item,runId:"r",scope:{connectionId:"live"},...props}));
}
test("preview, missing Tally and ambiguous rows cannot start evidence queries",()=>{
  assert.doesNotMatch(render({preview:true}),/<button/);
  assert.doesNotMatch(render({item:{...item,books:null}}),/<button/);
  assert.doesNotMatch(render({item:{...item,bucket:"duplicate"}}),/<button/);
  assert.match(render({item:{...item,books:null,g2b:{laterBooking:item.books}}}),/<button/);
});
test("renders voucher lines, referenced payment and settlement caution",()=>{
  const html=render({},sample);
  assert.match(html,/Insurance/);
  assert.match(html,/Payment P5/);
  assert.match(html,/do not confirm settlement/);
  assert.match(render({},{...sample,voucherLines:null,entries:[]}),/No exact bill reference/);
});

test("supplier-wide payments are separate from net bill and unverified amounts stay unknown",()=>{
  const supplierLedger={opening:5,closing:10,variance:0,billNet:60,transactionCount:1,activity:[],
    transactions:[{date:"2026-05-01",type:"Payment",number:"47",amount:-50,onAccount:-50}]};
  const html=render({},{...sample,supplierLedger});
  assert.match(html,/On account/);
  assert.match(html,/₹50 Dr/);
  assert.match(html,/₹60 Cr/);
  assert.match(render({},{...sample,supplierLedger:{...supplierLedger,billNet:null,variance:null}}),/Unverified/);
});

test("show a check when a voucher ledger rate disagrees with GSTR-2A",()=>{
  const g2a={raw:{itms:[{itm_det:{rt:5,txval:8095}}]}};
  const result={...sample,voucherLines:[{ledger:"Input SGST - @ 9%",amount:202}]};
  assert.match(render({item:{...item,g2a}},result),/ledger name differs/);
  assert.doesNotMatch(render({},result),/ledger name differs/);
});
