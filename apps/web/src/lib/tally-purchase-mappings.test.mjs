import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

function moduleUrl(file, replace = s=>s) {
  const source = readFileSync(new URL(file,import.meta.url),"utf8");
  const js = ts.transpileModule(replace(source), {
    compilerOptions: {module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}
  }).outputText;
  return "data:text/javascript;base64,"+Buffer.from(js).toString("base64");
}
const envelope=moduleUrl("./tally-purchase-live-envelope.ts");
const {prepareLiveTallyCatalogue}=await import(moduleUrl("./tally-purchase-posting.ts", source=>
  source.replace("@/lib/tally-purchase-live-envelope",envelope)
    .replace(/^import .*from "@\/lib\/(api-client|tally-company-selection)";/gm,"")
));
for (const description of ["BILLET (T)", "BILLET;MS (130 X 130)"]) {
  test(description+" keeps the company's mapped item outside the top 12",()=>{
    const other=Array.from({length:20},(_,n)=>({name:description+" "+n,hsnCode:"72071920",unitName:"MT"}));
    const target={name:"MS BILLETS",hsnCode:"720719",unitName:"MTS"};
    const pick=(hsn,stockItems=[...other,target])=>prepareLiveTallyCatalogue(
      {source:"live_tally",masters:{stockItems}},
      {lines:[{description,hsn:"72071920",unit:"MT"}]}, {},[{hsn,name:target.name}]
    ).compactResult.masters.stockItems.filter(row=>row.name===target.name);
    assert.equal(pick("7204").length,0);
    assert.equal(pick("72071920").length,1);
    assert.equal(pick("720719").length,1);
    assert.equal(pick("720719",other).length,0);
    assert.equal(pick("720719",[target,{...target,guid:"duplicate"}]).length,2);
  });
}
