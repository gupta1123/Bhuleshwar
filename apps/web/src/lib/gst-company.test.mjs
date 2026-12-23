import test from "node:test";
import assert from "node:assert/strict";
import { chooseCompany, scopeKey } from "./gst-company.ts";

const a = {companyId:"a",companyName:"A",connectionId:"1",financialYear:"2025-26"};
const b = {companyId:"b",companyName:"B",connectionId:"1"};
const options = [a,b];
const online = {bridgeConnected:true,companyLoaded:true,tallyReachable:true,lastCompanyName:"A"};
const live = new Map([["1",online]]);
test("active company wins over stale GST preference",()=>{
  assert.equal(chooseCompany(options,live,scopeKey(b)).selected,a);
});
test("several active companies or ambiguous years require a choice",()=>{
  const both = new Map([...live,["2",{...online,lastCompanyName:"B"}]]);
  assert.equal(chooseCompany([a,{...b,connectionId:"2"}],both,scopeKey(a)).selected,undefined);
  assert.equal(chooseCompany([a,{...a,financialYear:"2026-27"}],live,null).selected,undefined);
});
test("offline fallback only selects an authorized saved company",()=>{
  assert.equal(chooseCompany(options,new Map(),scopeKey(b)).selected,b);
  assert.equal(chooseCompany(options,new Map(),"unknown").selected,undefined);
  assert.equal(chooseCompany([b],new Map(),null).selected,b);
});
test("manual choice survives refresh but not revoked access",()=>{
  const result = chooseCompany(options,live,null,b);
  assert.equal(result.selected,b);
  assert.equal(result.offline,true);
  assert.equal(chooseCompany([a],live,null,b).selected,undefined);
});
test("replacement connection resolves by company and year",()=>{
  const next={...a,connectionId:"3"};
  assert.equal(chooseCompany([next,b],new Map(),scopeKey(a)).selected,next);
});
