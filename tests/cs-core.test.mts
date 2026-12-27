import test from "node:test";
import assert from "node:assert/strict";
import {
  CS_MONTH_MIN_SEN,
  credentialHash,
  csText,
  decodeReceiptImage,
  emailFingerprint,
  isValidCustomerPhone,
  isUuid,
  money,
  normalizeBankRef,
  planFor,
  planSubmitTransition,
  quoteMessage,
  reserveMessage,
  sha256Bytes,
  statusMessage,
  testPhoneAllowed,
  testPriceSen,
} from "../lib/cs-core.ts";

const PNG_1X1 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

test("plan pricing boundaries", () => {
  assert.equal(planFor(150), "3h");
  assert.equal(planFor(350), "day");
  assert.equal(planFor(1900), "week");
  assert.equal(planFor(7500), "month");
  assert.equal(planFor(9000), "month");
  assert.equal(planFor(CS_MONTH_MIN_SEN - 1), null);
  assert.equal(planFor(0), null);
  assert.equal(money(150), "RM1.50");
});

test("test inventory prices follow duration tier", () => {
  const product = {
    id: 1, name: "", accountEmail: "", accountPassword: "", accountNote: "",
    price3hSen: 150, priceDaySen: 350, priceWeekSen: 1900, priceMonthSen: 7500,
    enabled: true, issued: false, accountExpiryDate: null,
  };
  assert.equal(testPriceSen(product, "3h"), 150);
  assert.equal(testPriceSen(product, "month"), 7500);
  assert.equal(testPriceSen({ ...product, priceDaySen: 0 }, "day"), 0);
});

test("receipt image decoding accepts real png and rejects fake image", () => {
  const ok = decodeReceiptImage(`data:image/png;base64,${PNG_1X1}`, 3_000_000);
  assert.ok(!("error" in ok));
  if (!("error" in ok)) {
    assert.equal(ok.mime, "image/png");
    assert.equal(ok.data.length > 0, true);
    assert.equal(ok.sha256, sha256Bytes(ok.data));
  }
  const fake = decodeReceiptImage("data:image/png;base64,SGVsbG8gd29ybGQ=", 3_000_000);
  assert.deepEqual(fake, { error: "not an image" });
  const wrongType = decodeReceiptImage(`data:image/gif;base64,${PNG_1X1}`, 3_000_000);
  assert.deepEqual(wrongType, { error: "unsupported image type" });
  const tooBig = decodeReceiptImage(`data:image/png;base64,${PNG_1X1}`, 10);
  assert.deepEqual(tooBig, { error: "image too large or empty" });
  const missing = decodeReceiptImage("", 3_000_000);
  assert.deepEqual(missing, { error: "image missing" });
});

test("credential and email fingerprints are deterministic and non-plaintext", () => {
  const hash = credentialHash(" secret123 ");
  assert.equal(hash, credentialHash("secret123"));
  assert.notEqual(hash, "secret123");
  assert.equal(hash.length, 64);
  assert.equal(emailFingerprint(" Owner@Example.COM "), emailFingerprint("owner@example.com"));
  assert.notEqual(emailFingerprint("owner@example.com"), "owner@example.com");
});

test("bank reference and phone normalization", () => {
  assert.equal(normalizeBankRef("  may   bank-123 "), "MAY BANK-123");
  assert.equal(normalizeBankRef("x".repeat(90)).length, 80);
  assert.equal(isValidCustomerPhone("+60 12-345 6789"), "60123456789");
  assert.equal(isValidCustomerPhone("123"), "");
  assert.equal(testPhoneAllowed("60123456789", "60123, 60123456789"), true);
  assert.equal(testPhoneAllowed("60123456780", "60123456789"), false);
  assert.equal(isUuid("123e4567-e89b-12d3-a456-426614174000"), true);
  assert.equal(isUuid("not-a-uuid"), false);
});

test("localized messages keep English and Malay separate", () => {
  assert.equal(csText("closed", "en").includes("closed"), true);
  assert.equal(csText("closed", "bm").includes("ditutup"), true);
  const at = new Date("2026-12-27T14:00:00Z");
  assert.match(quoteMessage(150, "en"), /RM1\.50/);
  assert.match(quoteMessage(150, "bm"), /RM1\.50/);
  const reserveEn = reserveMessage("en", { sen: 150, expiresAt: at, extend: false });
  const reserveBm = reserveMessage("bm", { sen: 150, expiresAt: at, extend: false });
  assert.match(reserveEn, /22:00 MYT|21:00 MYT|23:00 MYT/);
  assert.match(reserveBm, /Bayar RM1\.50/);
  assert.notEqual(reserveEn, reserveBm);
  const extend = reserveMessage("bm", {
    sen: 350, expiresAt: at, extend: true,
    oldEnd: new Date("2026-12-27T15:00:00Z"), newEnd: new Date("2026-12-28T15:00:00Z"),
  });
  assert.match(extend, /Sambung 1 hari/);
  assert.match(statusMessage("en", { status: "review", sen: 150 }), /review/i);
});

test("status messages never claim approval for held or review orders", () => {
  for (const lang of ["bm", "en"] as const) {
    const held = statusMessage(lang, { status: "held", sen: 150, expiresAt: new Date().toISOString() });
    const review = statusMessage(lang, { status: "review", sen: 150 });
    assert.equal(/approved|diluluskan/i.test(held), false);
    assert.equal(/approved|diluluskan/i.test(review), false);
  }
});

test("submit transitions keep payment proofs instead of dropping them", () => {
  assert.deepEqual(planSubmitTransition("held", true), {
    status: "review", messageKey: "receiptOk", auditAction: "submit", needsReacquire: false,
  });
  assert.deepEqual(planSubmitTransition("held", false), {
    status: "exception", messageKey: "receiptLate", auditAction: "late_proof", needsReacquire: false,
  });
  assert.deepEqual(planSubmitTransition("expired"), {
    status: "exception", messageKey: "receiptLate", auditAction: "late_proof", needsReacquire: false,
  });
  assert.deepEqual(planSubmitTransition("cancelled"), {
    status: "exception", messageKey: "receiptLate", auditAction: "late_proof", needsReacquire: false,
  });
  assert.deepEqual(planSubmitTransition("review"), {
    status: "review", messageKey: "receiptCorrection", auditAction: "resubmit", needsReacquire: false,
  });
  assert.deepEqual(planSubmitTransition("exception"), {
    status: "exception", messageKey: "receiptManual", auditAction: "resubmit_exception", needsReacquire: false,
  });
  assert.equal(planSubmitTransition("rejected").needsReacquire, true);
  assert.equal(planSubmitTransition("rejected").status, "review");
});
