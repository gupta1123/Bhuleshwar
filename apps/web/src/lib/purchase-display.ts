type Case = { tallyPosting?: { status:string; voucherNumber:string|null; verificationStatus:string|null } | null };
export function tallyText(item:Case) {
  const p=item.tallyPosting;
  const ref=p?.voucherNumber ? " · #"+p.voucherNumber : "";
  if(p && ["approved","queued","creating"].includes(p.status))
    return {text:p.status==="creating"?"Posting…":p.status==="approved"?"Preparing to post":"Queued for Tally",cls:"text-amber-800"};
  if(p?.status==="created" && p.verificationStatus==="verified" && ref)
    return {text:"Posted"+ref,cls:"font-medium text-[#2d6a4f]"};
  if(p && (p.voucherNumber!=null || p.status==="verification_required" || p.status==="created"))
    return {text:"Check Tally"+ref,cls:"font-semibold text-[#8c1d18]"};
  if(p?.status==="failed") return {text:"Posting failed",cls:"font-semibold text-[#8c1d18]"};
  return {text:"Not posted",cls:"text-[#a89d91]"};
}
