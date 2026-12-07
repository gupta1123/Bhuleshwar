import assert from "node:assert/strict";
import test from "node:test";
import { purchaseCaseIdentity } from "./purchase-case-identity.ts";

const invoice = (vendorName, buyerName, invoiceNumber, buyerGstin) => ({
  type: "Tax Invoice", fields: { vendorName, buyerName, invoiceNumber, buyerGstin },
});
const direct = invoice("Vishwa Geeta Ispat", "BSAPL - F.Y. 2025-2027", "VGI/7709");
const upstream = invoice("Shaurya Ispat", "Vishwa Geeta Ispat", "SI/4153");

test("register supplier and heading use the same invoice in either order", () => {
  for (const docs of [[direct, upstream], [upstream, direct], [upstream, direct, direct]]) {
    assert.deepEqual(purchaseCaseIdentity(docs), {
      supplier: "Vishwa Geeta Ispat", invoiceNumber: "VGI/7709", title: "Vishwa Geeta Ispat / VGI/7709",
    });
  }
});
test("matches BSAPL by GSTIN when the buyer name is unreadable", () => {
  assert.equal(purchaseCaseIdentity([invoice("Indrayani", "", "2004", "27AAACB2203M1ZZ")]).title, "Indrayani / 2004");
});
test("never substitutes BSAPL or an upstream seller for an unknown supplier", () => {
  for (const docs of [[upstream], [invoice("BSAPL", "Bhuleshwar Steel", "14")],
    [invoice("Unknown", "Bhuleshwar Steel", "14"), upstream], [direct, invoice("Other", "BSAPL", "42")]]) {
    assert.equal(purchaseCaseIdentity(docs).supplier, "Supplier pending");
  }
  assert.equal(purchaseCaseIdentity([upstream]).invoiceNumber, "");
});
test("multiple bills from the same direct supplier retain the name without guessing a number", () => {
  assert.equal(purchaseCaseIdentity([direct, invoice("Vishwa Geeta Ispat", "BSAPL", "42")]).title, "Vishwa Geeta Ispat");
});

test("Hanuman 437 uses the named direct copy when another copy lacks a seller", () => {
  const named = invoice("M/S Hanuman Trading Company", "BSAPL", "437");
  const blank = invoice("", "Bhuleshwar Steel", "437");
  const motherBill = invoice("VRKP Ispat", "Hanuman Trading Company", "VI26Y-05719");
  for (const docs of [[blank, motherBill, named], [named, blank, motherBill]]) {
    assert.equal(purchaseCaseIdentity(docs).title, "Hanuman Trading Company / 437");
  }
  for (const other of [invoice("", "BSAPL", "438"), invoice("", "BSAPL", ""),
    invoice("Different seller", "BSAPL", "437")]) {
    assert.equal(purchaseCaseIdentity([named, other]).supplier, "Supplier pending");
  }
});


test("Hanuman 437 resolves via same-invoice copies with OCR-garbled buyer and direct E-Way Bill", () => {
  const blankDirect = invoice("", "Bhuleshwar Steel and Alloys Pvt Ltd", "437");
  const truncatedCopy = invoice("HANUMAN TRADING COMPANY", "Steel Ltd", "437");
  const ocrMisreadCopy = {
    type: "Invoice",
    fields: { vendorName: "M/S Hanuman Trading Company", buyerName: "M/S Bhuwalka Steel and Alloys Pvt. Ltd.", invoiceNumber: "437" },
  };
  const directEWay = {
    type: "E-Way Bill",
    fields: { vendorName: "HANUMAN TRADING COMPANY", buyerName: "Bhuleshwar Steel and Alloys Pvt Ltd", referenceInvoiceNumber: "437" },
  };
  const motherBill = {
    type: "Tax Invoice",
    fields: { vendorName: "VRKP ISPAT PVT LTD", buyerName: "HANUMAN TRADING COMPANY", buyerGstin: "29AAGPS1868Q1ZO", invoiceNumber: "VI26Y-05719" },
  };

  assert.deepEqual(
    purchaseCaseIdentity([blankDirect, directEWay, truncatedCopy, motherBill, ocrMisreadCopy]),
    { supplier: "HANUMAN TRADING COMPANY", invoiceNumber: "437", title: "HANUMAN TRADING COMPANY / 437" }
  );

  assert.deepEqual(
    purchaseCaseIdentity([blankDirect, directEWay, motherBill]),
    { supplier: "HANUMAN TRADING COMPANY", invoiceNumber: "437", title: "HANUMAN TRADING COMPANY / 437" }
  );

  assert.deepEqual(
    purchaseCaseIdentity([truncatedCopy, directEWay, motherBill]),
    { supplier: "HANUMAN TRADING COMPANY", invoiceNumber: "437", title: "HANUMAN TRADING COMPANY / 437" }
  );

  const collidingUpstream = {
    type: "Tax Invoice",
    fields: { vendorName: "VRKP ISPAT PVT LTD", buyerName: "HANUMAN TRADING COMPANY", buyerGstin: "29AAGPS1868Q1ZO", invoiceNumber: "437" },
  };
  assert.equal(
    purchaseCaseIdentity([blankDirect, directEWay, collidingUpstream]).title,
    "HANUMAN TRADING COMPANY / 437"
  );
});
