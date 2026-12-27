-- Customer-service orders, holds, isolated test stock and audit trail.
-- Additive only; apply before deploying code that calls lib/cs.ts.

CREATE TABLE IF NOT EXISTS "CSChat" (
  "test" boolean NOT NULL DEFAULT false,
  "chatId" text NOT NULL,
  "customerPhone" text NOT NULL DEFAULT '',
  "lang" text NOT NULL DEFAULT 'bm',
  "paused" boolean NOT NULL DEFAULT false,
  "requested" boolean NOT NULL DEFAULT false,
  "remind" boolean NOT NULL DEFAULT false,
  "updatedAt" timestamp(3) NOT NULL DEFAULT now(),
  PRIMARY KEY ("test", "chatId")
);

CREATE TABLE IF NOT EXISTS "CSTestProduct" (
  "id" serial PRIMARY KEY,
  "name" text NOT NULL DEFAULT '',
  "accountEmail" text NOT NULL DEFAULT '',
  "accountPassword" text NOT NULL DEFAULT '',
  "accountNote" text NOT NULL DEFAULT '',
  "price3hSen" integer NOT NULL DEFAULT 150,
  "priceDaySen" integer NOT NULL DEFAULT 350,
  "priceWeekSen" integer NOT NULL DEFAULT 1900,
  "priceMonthSen" integer NOT NULL DEFAULT 7500,
  "enabled" boolean NOT NULL DEFAULT true,
  "issued" boolean NOT NULL DEFAULT false,
  "accountExpiryDate" timestamp(3),
  "createdAt" timestamp(3) NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "CSTestRental" (
  "id" serial PRIMARY KEY,
  "productId" integer NOT NULL REFERENCES "CSTestProduct"("id") ON DELETE RESTRICT,
  "customerPhone" text NOT NULL,
  "chatId" text NOT NULL DEFAULT '',
  "durationType" text NOT NULL DEFAULT 'month',
  "status" text NOT NULL DEFAULT 'active',
  "startAt" timestamp(3) NOT NULL DEFAULT now(),
  "endAt" timestamp(3) NOT NULL,
  "createdAt" timestamp(3) NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "CSTestRental_product_status_idx" ON "CSTestRental" ("productId", "status", "endAt");
CREATE INDEX IF NOT EXISTS "CSTestRental_customer_idx" ON "CSTestRental" ("customerPhone", "status");

CREATE TABLE IF NOT EXISTS "CSOrder" (
  "id" text PRIMARY KEY,
  "test" boolean NOT NULL DEFAULT false,
  "customerPhone" text NOT NULL,
  "chatId" text NOT NULL,
  "lang" text NOT NULL DEFAULT 'bm',
  "status" text NOT NULL DEFAULT 'held'
    CHECK ("status" IN ('held', 'review', 'approved', 'rejected', 'expired', 'cancelled', 'exception')),
  "sen" integer NOT NULL CHECK ("sen" > 0),
  "productId" integer NOT NULL,
  "rentalId" integer,
  "extend" boolean NOT NULL DEFAULT false,
  "oldEnd" timestamp(3),
  "newEnd" timestamp(3),
  "expiresAt" timestamp(3),
  "receiptId" integer,
  "messageId" text NOT NULL DEFAULT '',
  "reason" text NOT NULL DEFAULT '',
  "bankRef" text,
  "verifiedSen" integer,
  "reviewedBy" text,
  "reviewedAt" timestamp(3),
  "deliveryStatus" text NOT NULL DEFAULT 'none',
  "deliveryMessageId" text,
  "deliveredAt" timestamp(3),
  "deliveryUpdatedAt" timestamp(3),
  "deliveryError" text NOT NULL DEFAULT '',
  "createdAt" timestamp(3) NOT NULL DEFAULT now(),
  "updatedAt" timestamp(3) NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "CSOrder_chat_idx" ON "CSOrder" ("test", "chatId", "createdAt");
CREATE INDEX IF NOT EXISTS "CSOrder_customer_idx" ON "CSOrder" ("test", "customerPhone", "createdAt");
CREATE INDEX IF NOT EXISTS "CSOrder_status_expiry_idx" ON "CSOrder" ("status", "expiresAt");
CREATE INDEX IF NOT EXISTS "CSOrder_product_idx" ON "CSOrder" ("test", "productId", "status");

CREATE UNIQUE INDEX IF NOT EXISTS "CSOrder_receipt_unique" ON "CSOrder" ("receiptId") WHERE "receiptId" IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "CSOrder_bank_ref_unique" ON "CSOrder" ("test", "bankRef") WHERE "bankRef" IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "CSOrder_message_unique" ON "CSOrder" ("test", "chatId", "messageId") WHERE "messageId" <> '';
CREATE UNIQUE INDEX IF NOT EXISTS "CSOrder_one_open_lock_per_product" ON "CSOrder" ("test", "productId")
  WHERE "status" IN ('held', 'review');

CREATE TABLE IF NOT EXISTS "CSAudit" (
  "id" serial PRIMARY KEY,
  "orderId" text,
  "receiptId" integer,
  "actor" text NOT NULL,
  "action" text NOT NULL,
  "reason" text NOT NULL DEFAULT '',
  "createdAt" timestamp(3) NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "CSAudit_order_idx" ON "CSAudit" ("orderId", "createdAt");
CREATE INDEX IF NOT EXISTS "CSAudit_receipt_idx" ON "CSAudit" ("receiptId", "createdAt");

-- Credential prevention record: hashes only, never plaintext email or password.
CREATE TABLE IF NOT EXISTS "CSIssuedAccount" (
  "id" serial PRIMARY KEY,
  "test" boolean NOT NULL DEFAULT false,
  "productId" integer NOT NULL,
  "passwordHash" text NOT NULL,
  "emailHash" text NOT NULL DEFAULT '',
  "orderId" text,
  "receiptId" integer,
  "createdAt" timestamp(3) NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "CSIssuedAccount_lookup_idx" ON "CSIssuedAccount" ("test", "productId", "passwordHash");
CREATE UNIQUE INDEX IF NOT EXISTS "CSIssuedAccount_order_unique" ON "CSIssuedAccount" ("orderId") WHERE "orderId" IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "CSIssuedAccount_receipt_unique" ON "CSIssuedAccount" ("receiptId") WHERE "receiptId" IS NOT NULL;

-- Owner-confirmed product/email mapping required before rotation is suggested.
CREATE TABLE IF NOT EXISTS "CSRotationMapping" (
  "productId" integer PRIMARY KEY REFERENCES "Product"("id") ON DELETE CASCADE,
  "email" text NOT NULL,
  "verifiedBy" text,
  "verifiedAt" timestamp(3)
);

-- Test-number allowlist for deployments where CS_TEST_PHONES cannot be set.
CREATE TABLE IF NOT EXISTS "CSAllowedPhone" (
  "testPhone" text PRIMARY KEY,
  "addedAt" timestamp(3) NOT NULL DEFAULT now()
);

-- Receipt status 'superseded' marks a correction that replaced an earlier pending proof.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'CSOrder_receiptId_fkey') THEN
    ALTER TABLE "CSOrder"
      ADD CONSTRAINT "CSOrder_receiptId_fkey" FOREIGN KEY ("receiptId") REFERENCES "Receipt"("id") ON DELETE SET NULL
      NOT VALID;
  END IF;
END $$;
