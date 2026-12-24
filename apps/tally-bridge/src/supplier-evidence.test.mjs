import test from "node:test";
import assert from "node:assert/strict";
import {supplierAllocations,supplierHistory} from "./bridge.mjs";

test("exact supplier references separate advances and ignore cancelled, optional and unrelated entries",()=>{
  const row=(type,kind,ref="1783",ledger="Steel",flags="")=>`<VOUCHER>${flags}<DATE>20261103</DATE>
    <VOUCHERTYPENAME>${type}</VOUCHERTYPENAME><ALLLEDGERENTRIES.LIST>
    <LEDGERNAME>${ledger}</LEDGERNAME><BILLALLOCATIONS.LIST><NAME>${ref}</NAME>
    <BILLTYPE>${kind}</BILLTYPE><AMOUNT>-50.25</AMOUNT></BILLALLOCATIONS.LIST></ALLLEDGERENTRIES.LIST></VOUCHER>`;
  const xml=row("Purchase","New Ref")+row("Payment","Agst Ref")+row("Credit Note","Agst Ref")+
    row("Debit Note","Agst Ref")+row("Payment","Advance","other")+row("Payment","Advance","1783","Other")+
    row("Journal","Agst Ref","1783","Steel","<ISCANCELLED>Yes</ISCANCELLED>")+
    row("Payment","Agst Ref","1783","Steel","<ISOPTIONAL>Yes</ISOPTIONAL>");
  const result=supplierAllocations(xml,"Steel","1783");
  assert.deepEqual(result.entries.map(e=>e.type),["Purchase","Payment","Credit Note","Debit Note"]);
  assert.equal(result.entries[0].amount,-50.25);
  assert.equal(result.otherAdvances,1);
});

test("show ledger lines only for a unique original in the selected supplier and voucher",()=>{
  const xml=`<VOUCHER><DATE>20261103</DATE><VOUCHERNUMBER>P1</VOUCHERNUMBER><REFERENCE>1783</REFERENCE>
    <LEDGERENTRIES.LIST><LEDGERNAME>Steel</LEDGERNAME><AMOUNT>198</AMOUNT></LEDGERENTRIES.LIST>
    <LEDGERENTRIES.LIST><LEDGERNAME>Insurance</LEDGERNAME><AMOUNT>-198</AMOUNT></LEDGERENTRIES.LIST>
    </VOUCHER>`;
  const target={voucherNumber:"P1",voucherDate:"2026-11-03"};
  assert.equal(supplierAllocations(xml,"Steel","1783",target).voucherLines[1].amount,-198);
  assert.equal(supplierAllocations(xml+xml,"Steel","1783",target).voucherLines,null);
  assert.equal(supplierAllocations(xml,"Other","1783",target).voucherLines,null);
  assert.equal(supplierAllocations(xml,"Steel","1784",target).voucherLines,null);
  assert.equal(supplierAllocations(xml,"Steel","1783",{...target,voucherDate:"2026-10-03"}).voucherLines,null);
});

test("invoice query targets only one ledger, excludes unrelated bill references and preserves allocation type", async()=>{
  const date=new Date().toISOString().slice(0,10);
  const target={companyName:"Co",ledgerName:"Steel",invoice:"1783",invoiceDate:date};
  const calls=[];
  const read=async (_,options)=>{
    calls.push(options);
    assert.equal(options.companyName,"Co");
    if (options.tallyType==="Ledger") return "";
    assert.equal(options.tallyType,"Voucher");
    assert.match(options.formulae[0].formula,/Steel/);
    if(calls.length>1) return "";
    return `<VOUCHER><VOUCHERTYPENAME>Journal</VOUCHERTYPENAME><ALLLEDGERENTRIES.LIST>
      <LEDGERNAME>Steel</LEDGERNAME><BILLALLOCATIONS.LIST><NAME>1783</NAME>
      <BILLTYPE>Agst Ref</BILLTYPE><AMOUNT>700</AMOUNT></BILLALLOCATIONS.LIST>
      <BILLALLOCATIONS.LIST><NAME>Other</NAME><AMOUNT>999</AMOUNT></BILLALLOCATIONS.LIST>
      </ALLLEDGERENTRIES.LIST></VOUCHER>`;
  };
  const config={tallyUrl:"http://127.0.0.1:9000"};
  const {result:{supplierEvidence:e}}=await supplierHistory(config,target,read);
  assert.equal(e.entries.length,1);
  assert.equal(e.entries[0].type,"Journal");
  assert.equal(e.entries[0].amount,700);
  assert.equal(e.invoiceDate,date);
  await assert.rejects(supplierHistory(config,{...target,ledgerNames:["Other"]},read),/Invalid supplier/);
});

test("bridge prior year, reconcile supplier separately and keep advances off the bill",()=>{
  const voucher=(date,type,amount,kind="",name="A",number="1")=>'<VOUCHER><DATE>'+date+'</DATE><VOUCHERTYPENAME>'+type+'</VOUCHERTYPENAME><VOUCHERNUMBER>'+number+'</VOUCHERNUMBER><REFERENCE>A</REFERENCE><ALLLEDGERENTRIES.LIST><LEDGERNAME>Steel</LEDGERNAME><AMOUNT>'+amount+'</AMOUNT>'+
    (kind?'<BILLALLOCATIONS.LIST><NAME>'+name+'</NAME><BILLTYPE>'+kind+'</BILLTYPE><AMOUNT>'+amount+'</AMOUNT></BILLALLOCATIONS.LIST>':'')+
    '</ALLLEDGERENTRIES.LIST></VOUCHER>';
  const original=voucher("20260331","Purchase","118.20","New Ref");
  const history=original+voucher("20260404","Payment","50.20 Dr","Agst Ref")+
    voucher("20260405","Debit Note","-8","Agst Ref")+voucher("20260406","Journal","-10")+
    voucher("20260407","Payment","-20","Advance","unrelated")+voucher("20260408","Payment","-15","On Account","")+
    voucher("20260409","Credit Note","1 Cr","Agst Ref");
  const target={voucherDate:"2026-03-31",voucherNumber:"1"};
  const pre=voucher("20260301","Payment","-118.20","New Ref");
  const applied=voucher("20260331","Purchase","118.20","Agst Ref");
  const check=xml=>supplierAllocations(xml,"Steel","A",target,{opening:0,closing:0}).supplierLedger;
  assert.equal(check(pre+applied).billNet,0);
  assert.equal(check(pre+applied).paymentFirst,true);
  assert.equal(check(pre+applied.replace("Agst Ref","On Account")).billNet,null);
  assert.equal(check(pre+applied.replace("Purchase","Journal")).billNet,null);
  assert.equal(check(pre.replace("20260301","20260401")+applied).billNet,null);
  const x=supplierAllocations(history,"Steel","A",target,{opening:500,closing:2100});
  assert.equal(x.supplierLedger.variance,0);
  assert.equal(x.supplierLedger.billNet,61);
  assert.equal(x.supplierLedger.transactionCount,7);
  assert.equal(x.otherAdvances,1);
  assert.equal(x.supplierLedger.transactions[3].unallocated,-10);
  assert.equal(x.supplierLedger.transactions[4].advance,-20);
  assert.equal(x.supplierLedger.transactions[5].onAccount,-15);
  assert.equal(JSON.stringify(x).includes("unrelated"),false);
  for(const [data,balances] of [[history,{}],[history,{opening:0,closing:0}],[history+original,{opening:500,closing:13920}]]){
    assert.equal(supplierAllocations(data,"Steel","A",target,balances).supplierLedger.billNet,null);
  }
});
