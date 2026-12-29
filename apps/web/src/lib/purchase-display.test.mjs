import test from "node:test";
import assert from "node:assert/strict";
import {tallyText} from "./purchase-display.ts";
test("register and dashboard distinguish unverified outcomes even without a voucher number",()=>{
  const label=(status,voucherNumber=null,verificationStatus=null)=>tallyText({tallyPosting:{status,voucherNumber,verificationStatus}}).text;
  assert.equal(label("queued"),"Queued for Tally");
  assert.equal(label("approved"),"Preparing to post");
  assert.equal(label("failed"),"Posting failed");
  assert.equal(label("creating"),"Posting…");
  for(const status of ["verification_required","created"])assert.equal(label(status),"Check Tally");
  assert.equal(label("failed","V12"),"Check Tally · #V12");
  assert.equal(label("created","V12","verified"),"Posted · #V12");
  assert.equal(label("draft"),"Not posted");
});
