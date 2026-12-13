import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";

function extract(path, from, until) {
  const src = fs.readFileSync(new URL("../components/" + path, import.meta.url), "utf8").replaceAll("\r\n","\n");
  const start = src.indexOf(from);
  const end = src.indexOf(until, start);
  assert.ok(start >= 0 && end > start);
  return ts.transpileModule(src.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
}

test("case polling recovers from a denied read and a queued response without submitting", async () => {
  const source = extract("cases/TallyPurchasePostingPanel.tsx", "// Use the case-scoped read", "useEffect(() => {\n    if (!dirty");
  let state = {posting:{id:"a",status:"queued",commandId:"x",revision:1}};
  const responses = [null, state, {posting:{...state.posting,status:"created",tallyVoucherNumber:"INV-1"}}];
  const timers = [];
  const deps = {
    window:{setTimeout:fn=>timers.push(fn)},useEffect:fn=>fn(),caseId:"1",payload:state,load:()=>{},
    fetchTallyPurchasePosting:async()=>{const value=responses.shift();if(!value)throw Error("403");return value},
    setPayload:fn=>{state=fn(state)},setNotice:()=>{},postingProgressMessage:()=> "waiting",
  };
  Function(...Object.keys(deps),source)(...Object.values(deps));
  for(let n=0;n<3;n++)await timers.shift()();
  assert.equal(state.posting.tallyVoucherNumber,"INV-1");
  assert.equal(timers.length,0);
});

test("a lost upload response recovers only the exact draft and a lost enqueue checks progress", async () => {
  const source = extract("workspace/BatchCases.tsx", "const queueAnalysis = useCallback", "const start = async");
  const row={key:"1",uploadRequestId:"mine"};
  for(const id of ["mine","other"]){
    let attempts=0, queued=0;
    const deps={useCallback:fn=>fn,accessCompanyId:"company",optionsRef:{current:null},
      createDraftCase:async()=>{if(!attempts++)throw Error("lost");throw {duplicate:{id:"draft",status:"draft",uploadRequestId:id}}},
      getDuplicateCaseFromError:e=>e.duplicate, transient:()=>true,reconnect:async()=>{},
      enqueueCaseAnalysis:async()=>{queued++;throw Error("lost")},fetchCaseAnalysisProgress:async()=>({draft:{status:"succeeded"}}),
      patch:(key,patch)=>Object.assign(row,patch)};
    const upload=Function(...Object.keys(deps),source+";return createCase")(...Object.values(deps));
    await upload(row);
    assert.equal(row.state,id==="mine"?"queued":"duplicate");
    assert.equal(queued,id==="mine"?1:0);
  }
});
