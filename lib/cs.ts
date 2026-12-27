import { randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { ensureReceiptTable } from "@/lib/receipts";
import { accountExpiryStatus, rentalEndAt, type DurationType } from "@/lib/rental";
import {
  CS_HOLD_MS,
  CS_MONTH_MIN_SEN,
  credentialHash,
  emailFingerprint,
  isValidCustomerPhone,
  normalizeLang,
  planFor,
  testPhoneAllowed,
  testPriceSen,
  type CSTestProduct,
  type CSTestRental,
  type CsLang,
  type CsOrderStatus,
} from "@/lib/cs-core";

export * from "@/lib/cs-core";

export type CsDb = Prisma.TransactionClient | PrismaClient;

export type CSOrder = {
  id: string;
  test: boolean;
  customerPhone: string;
  chatId: string;
  lang: string;
  status: CsOrderStatus;
  sen: number;
  productId: number;
  rentalId: number | null;
  extend: boolean;
  oldEnd: Date | null;
  newEnd: Date | null;
  expiresAt: Date | null;
  receiptId: number | null;
  messageId: string;
  reason: string;
  bankRef: string | null;
  verifiedSen: number | null;
  reviewedBy: string | null;
  reviewedAt: Date | null;
  deliveryStatus: string;
  deliveryMessageId: string | null;
  deliveredAt: Date | null;
  deliveryUpdatedAt: Date | null;
  deliveryError: string;
  createdAt: Date;
  updatedAt: Date;
};

export type CSChat = {
  test: boolean;
  chatId: string;
  customerPhone: string;
  lang: CsLang;
  paused: boolean;
  requested: boolean;
  remind: boolean;
  updatedAt: Date;
};

const CS_LOCK_KEY = 72639124;
const CS_SCHEMA_LOCK_KEY = 72639125;

const CS_SCHEMA_DDL = [
  `CREATE TABLE IF NOT EXISTS "CSChat" (
    "test" boolean NOT NULL DEFAULT false,
    "chatId" text NOT NULL,
    "customerPhone" text NOT NULL DEFAULT '',
    "lang" text NOT NULL DEFAULT 'bm',
    "paused" boolean NOT NULL DEFAULT false,
    "requested" boolean NOT NULL DEFAULT false,
    "remind" boolean NOT NULL DEFAULT false,
    "updatedAt" timestamp(3) NOT NULL DEFAULT now(),
    PRIMARY KEY ("test", "chatId")
  )`,
  `CREATE TABLE IF NOT EXISTS "CSTestProduct" (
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
  )`,
  `CREATE TABLE IF NOT EXISTS "CSTestRental" (
    "id" serial PRIMARY KEY,
    "productId" integer NOT NULL REFERENCES "CSTestProduct"("id") ON DELETE RESTRICT,
    "customerPhone" text NOT NULL,
    "chatId" text NOT NULL DEFAULT '',
    "durationType" text NOT NULL DEFAULT 'month',
    "status" text NOT NULL DEFAULT 'active',
    "startAt" timestamp(3) NOT NULL DEFAULT now(),
    "endAt" timestamp(3) NOT NULL,
    "createdAt" timestamp(3) NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS "CSTestRental_product_status_idx" ON "CSTestRental" ("productId", "status", "endAt")`,
  `CREATE INDEX IF NOT EXISTS "CSTestRental_customer_idx" ON "CSTestRental" ("customerPhone", "status")`,
  `CREATE TABLE IF NOT EXISTS "CSOrder" (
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
  )`,
  `CREATE INDEX IF NOT EXISTS "CSOrder_chat_idx" ON "CSOrder" ("test", "chatId", "createdAt")`,
  `CREATE INDEX IF NOT EXISTS "CSOrder_customer_idx" ON "CSOrder" ("test", "customerPhone", "createdAt")`,
  `CREATE INDEX IF NOT EXISTS "CSOrder_status_expiry_idx" ON "CSOrder" ("status", "expiresAt")`,
  `CREATE INDEX IF NOT EXISTS "CSOrder_product_idx" ON "CSOrder" ("test", "productId", "status")`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "CSOrder_receipt_unique" ON "CSOrder" ("receiptId") WHERE "receiptId" IS NOT NULL`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "CSOrder_bank_ref_unique" ON "CSOrder" ("test", "bankRef") WHERE "bankRef" IS NOT NULL`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "CSOrder_message_unique" ON "CSOrder" ("test", "chatId", "messageId") WHERE "messageId" <> ''`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "CSOrder_one_open_lock_per_product" ON "CSOrder" ("test", "productId")
    WHERE "status" IN ('held', 'review')`,
  `CREATE TABLE IF NOT EXISTS "CSAudit" (
    "id" serial PRIMARY KEY,
    "orderId" text,
    "receiptId" integer,
    "actor" text NOT NULL,
    "action" text NOT NULL,
    "reason" text NOT NULL DEFAULT '',
    "createdAt" timestamp(3) NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS "CSAudit_order_idx" ON "CSAudit" ("orderId", "createdAt")`,
  `CREATE INDEX IF NOT EXISTS "CSAudit_receipt_idx" ON "CSAudit" ("receiptId", "createdAt")`,
  `CREATE TABLE IF NOT EXISTS "CSIssuedAccount" (
    "id" serial PRIMARY KEY,
    "test" boolean NOT NULL DEFAULT false,
    "productId" integer NOT NULL,
    "passwordHash" text NOT NULL,
    "emailHash" text NOT NULL DEFAULT '',
    "orderId" text,
    "receiptId" integer,
    "createdAt" timestamp(3) NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS "CSIssuedAccount_lookup_idx" ON "CSIssuedAccount" ("test", "productId", "passwordHash")`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "CSIssuedAccount_order_unique" ON "CSIssuedAccount" ("orderId") WHERE "orderId" IS NOT NULL`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "CSIssuedAccount_receipt_unique" ON "CSIssuedAccount" ("receiptId") WHERE "receiptId" IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS "CSRotationMapping" (
    "productId" integer PRIMARY KEY REFERENCES "Product"("id") ON DELETE CASCADE,
    "email" text NOT NULL,
    "verifiedBy" text,
    "verifiedAt" timestamp(3)
  )`,
  `CREATE TABLE IF NOT EXISTS "CSAllowedPhone" (
    "testPhone" text PRIMARY KEY,
    "addedAt" timestamp(3) NOT NULL DEFAULT now()
  )`,
  `DO $$
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'CSOrder_receiptId_fkey') THEN
      ALTER TABLE "CSOrder"
        ADD CONSTRAINT "CSOrder_receiptId_fkey" FOREIGN KEY ("receiptId") REFERENCES "Receipt"("id") ON DELETE SET NULL
        NOT VALID;
    END IF;
  END $$`,
];

let csSchemaReady: Promise<void> | null = null;

/** Idempotent additive bootstrap. Mirrors prisma/migrations/20261227_cs_orders.sql. */
export function ensureCsTables(): Promise<void> {
  if (!csSchemaReady) {
    csSchemaReady = bootstrapCsSchema().catch((error) => {
      csSchemaReady = null;
      throw error;
    });
  }
  return csSchemaReady;
}

async function bootstrapCsSchema() {
  await ensureReceiptTable();
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${CS_SCHEMA_LOCK_KEY})`;
    for (const statement of CS_SCHEMA_DDL) {
      await tx.$executeRawUnsafe(statement);
    }
  });
}

export async function lockCS(tx: Prisma.TransactionClient) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${CS_LOCK_KEY})`;
}

export function withCsTransaction<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>) {
  return prisma.$transaction(fn, { maxWait: 5000, timeout: 20000 });
}

export async function expireHolds(tx: Prisma.TransactionClient, now: Date) {
  await tx.$executeRaw`
    WITH moved AS (
      UPDATE "CSOrder"
      SET status = 'expired',
          reason = CASE WHEN reason = '' THEN 'hold_expired' ELSE reason END,
          "updatedAt" = ${now}
      WHERE status = 'held' AND "expiresAt" IS NOT NULL AND "expiresAt" <= ${now}
      RETURNING id
    )
    INSERT INTO "CSAudit" ("orderId", actor, action, reason, "createdAt")
    SELECT id, 'system', 'hold_expired', '', ${now} FROM moved`;
}

export async function ensureChat(
  tx: Prisma.TransactionClient,
  test: boolean,
  chatId: string,
  customerPhone: string,
  lang: string | null | undefined,
  now: Date,
) {
  const rows = await tx.$queryRaw<CSChat[]>`
    SELECT * FROM "CSChat" WHERE test = ${test} AND "chatId" = ${chatId}`;
  const existing = rows[0] ?? null;
  const nextLang = normalizeLang(lang, existing?.lang ?? "bm");
  const saved = await tx.$queryRaw<CSChat[]>`
    INSERT INTO "CSChat" (test, "chatId", "customerPhone", lang, "updatedAt")
    VALUES (${test}, ${chatId}, ${customerPhone}, ${nextLang}, ${now})
    ON CONFLICT (test, "chatId") DO UPDATE SET
      "customerPhone" = EXCLUDED."customerPhone",
      lang = EXCLUDED.lang,
      "updatedAt" = EXCLUDED."updatedAt"
    RETURNING *`;
  return saved[0];
}

export async function setChat(
  tx: Prisma.TransactionClient,
  test: boolean,
  chatId: string,
  values: { paused?: boolean; requested?: boolean; remind?: boolean },
  now: Date,
) {
  const sets: Prisma.Sql[] = [];
  if (values.paused !== undefined) sets.push(Prisma.sql`"paused" = ${values.paused}`);
  if (values.requested !== undefined) sets.push(Prisma.sql`"requested" = ${values.requested}`);
  if (values.remind !== undefined) sets.push(Prisma.sql`"remind" = ${values.remind}`);
  sets.push(Prisma.sql`"updatedAt" = ${now}`);
  const rows = await tx.$queryRaw<CSChat[]>`
    UPDATE "CSChat" SET ${Prisma.join(sets, ", ")}
    WHERE test = ${test} AND "chatId" = ${chatId}
    RETURNING *`;
  return rows[0] ?? null;
}

export async function getOrder(db: CsDb, id: string, forUpdate = false) {
  const lock = forUpdate ? Prisma.sql`FOR UPDATE` : Prisma.empty;
  const rows = await db.$queryRaw<CSOrder[]>`
    SELECT * FROM "CSOrder" WHERE id = ${id} ${lock}`;
  return rows[0] ?? null;
}

export async function getOrderByMessage(db: CsDb, test: boolean, chatId: string, messageId: string) {
  if (!messageId) return null;
  const rows = await db.$queryRaw<CSOrder[]>`
    SELECT * FROM "CSOrder"
    WHERE test = ${test} AND "chatId" = ${chatId} AND "messageId" = ${messageId}
    LIMIT 1`;
  return rows[0] ?? null;
}

export async function recentChatOrders(db: CsDb, test: boolean, chatId: string, customerPhone: string, limit = 6) {
  return db.$queryRaw<CSOrder[]>`
    SELECT * FROM "CSOrder"
    WHERE test = ${test} AND "chatId" = ${chatId} AND "customerPhone" = ${customerPhone}
    ORDER BY "createdAt" DESC
    LIMIT ${limit}`;
}

export async function openReviewOrder(db: CsDb, test: boolean, chatId: string) {
  const rows = await db.$queryRaw<CSOrder[]>`
    SELECT * FROM "CSOrder"
    WHERE test = ${test} AND "chatId" = ${chatId} AND status = 'review'
    ORDER BY "createdAt" DESC LIMIT 1`;
  return rows[0] ?? null;
}

export async function createOrder(
  tx: Prisma.TransactionClient,
  input: {
    test: boolean;
    customerPhone: string;
    chatId: string;
    lang: CsLang;
    sen: number;
    productId: number;
    rentalId: number | null;
    extend: boolean;
    oldEnd: Date | null;
    newEnd: Date;
    expiresAt: Date;
    messageId: string;
    now: Date;
  },
) {
  const rows = await tx.$queryRaw<CSOrder[]>`
    INSERT INTO "CSOrder" (
      id, test, "customerPhone", "chatId", lang, status, sen, "productId", "rentalId",
      extend, "oldEnd", "newEnd", "expiresAt", "messageId", "createdAt", "updatedAt"
    ) VALUES (
      ${randomUUID()}, ${input.test}, ${input.customerPhone}, ${input.chatId}, ${input.lang},
      'held', ${input.sen}, ${input.productId}, ${input.rentalId}, ${input.extend},
      ${input.oldEnd}, ${input.newEnd}, ${input.expiresAt}, ${input.messageId}, ${input.now}, ${input.now}
    ) RETURNING *`;
  return rows[0];
}

export async function audit(
  tx: Prisma.TransactionClient,
  input: { orderId?: string | null; receiptId?: number | null; actor: string; action: string; reason?: string; now: Date },
) {
  await tx.$executeRaw`
    INSERT INTO "CSAudit" ("orderId", "receiptId", actor, action, reason, "createdAt")
    VALUES (${input.orderId ?? null}, ${input.receiptId ?? null}, ${input.actor}, ${input.action}, ${input.reason ?? ""}, ${input.now})`;
}

export async function lockProduct(tx: Prisma.TransactionClient, productId: number) {
  const rows = await tx.$queryRaw<{ id: number }[]>`
    SELECT id FROM "Product" WHERE id = ${productId} FOR UPDATE`;
  return rows.length === 1;
}

export async function heldProductIds(db: CsDb, now: Date, ignoreOrderId = "") {
  const rows = await db.$queryRaw<{ productId: number }[]>`
    SELECT DISTINCT "productId" FROM "CSOrder"
    WHERE NOT test AND "productId" IS NOT NULL
      AND (status = 'review' OR (status = 'held' AND "expiresAt" > ${now}))
      AND id <> ${ignoreOrderId}`;
  return new Set(rows.map((row) => row.productId));
}

export async function testHeldProductIds(db: CsDb, now: Date, ignoreOrderId = "") {
  const rows = await db.$queryRaw<{ productId: number }[]>`
    SELECT DISTINCT "productId" FROM "CSOrder"
    WHERE test AND "productId" IS NOT NULL
      AND (status = 'review' OR (status = 'held' AND "expiresAt" > ${now}))
      AND id <> ${ignoreOrderId}`;
  return new Set(rows.map((row) => row.productId));
}

export function isTestProductEligible(product: CSTestProduct, endAt: Date) {
  return (
    product.enabled &&
    product.accountEmail.trim() !== "" &&
    product.accountPassword.trim() !== "" &&
    accountExpiryStatus(product.accountExpiryDate, endAt) !== "expired"
  );
}

export async function activeTestRental(
  tx: Prisma.TransactionClient,
  customerPhone: string,
  chatId: string,
  rentalId: number | undefined,
  now: Date,
) {
  const rows = await tx.$queryRaw<CSTestRental[]>`
    SELECT * FROM "CSTestRental"
    WHERE "customerPhone" = ${customerPhone}
      AND "chatId" = ${chatId}
      AND status = 'active'
      AND "startAt" <= ${now}
      AND "endAt" > ${now}
      ${rentalId ? Prisma.sql`AND id = ${rentalId}` : Prisma.empty}
    ORDER BY id LIMIT 2`;
  return rows.length === 1 ? rows[0] : null;
}

export async function testStockAvailable(
  tx: Prisma.TransactionClient,
  productId: number,
  endAt: Date,
  now: Date,
  opts: { ignoreOrderId?: string; ignoreRentalId?: number } = {},
) {
  const products = await tx.$queryRaw<CSTestProduct[]>`
    SELECT * FROM "CSTestProduct" WHERE id = ${productId} FOR UPDATE`;
  const product = products[0];
  if (!product || !isTestProductEligible(product, endAt)) return false;
  if (!opts.ignoreRentalId && product.issued) return false;

  const rentalRows = await tx.$queryRaw<{ id: number }[]>`
    SELECT id FROM "CSTestRental"
    WHERE "productId" = ${productId}
      AND status = 'active'
      AND "endAt" > ${now}
      ${opts.ignoreRentalId ? Prisma.sql`AND id <> ${opts.ignoreRentalId}` : Prisma.empty}`;
  if (rentalRows.length > 0) return false;

  const holdRows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "CSOrder"
    WHERE test AND "productId" = ${productId}
      AND (status = 'review' OR (status = 'held' AND "expiresAt" > ${now}))
      AND id <> ${opts.ignoreOrderId ?? ""}`;
  return holdRows.length === 0;
}

export type MatchTestInput = {
  sen?: number;
  monthAuto?: boolean;
  customerPhone: string;
  chatId: string;
  rentalId?: number | null;
  extend?: boolean;
  ignoreOrderId?: string;
  pinnedProductId?: number;
};

export async function matchTestReceipt(tx: Prisma.TransactionClient, input: MatchTestInput) {
  const now = new Date();
  if (input.extend || input.rentalId != null) {
    const rental = await activeTestRental(tx, input.customerPhone, input.chatId, input.rentalId ?? undefined, now);
    if (!rental) return { error: "Sewaan ujian aktif tak dapat dipadankan." } as const;
    if (!input.monthAuto && input.pinnedProductId && rental.productId !== input.pinnedProductId) {
      return { error: "Tempoh sambungan tak tersedia." } as const;
    }
    const products = await tx.$queryRaw<CSTestProduct[]>`
      SELECT * FROM "CSTestProduct" WHERE id = ${rental.productId} FOR UPDATE`;
    const product = products[0];
    if (!product) return { error: "Akaun ujian tiada." } as const;
    const durationType: DurationType | null = input.monthAuto ? "month" : planFor(Number(input.sen));
    if (!durationType) return { error: "Pelan belum disahkan." } as const;
    const sen = input.monthAuto ? product.priceMonthSen : Number(input.sen);
    if (!Number.isInteger(sen) || sen <= 0 || testPriceSen(product, durationType) !== sen) {
      return { error: "Harga pelan tidak sepadan dengan akaun ujian." } as const;
    }
    const endAt = rentalEndAt(rental.endAt, durationType);
    const free = await testStockAvailable(tx, product.id, endAt, now, {
      ignoreOrderId: input.ignoreOrderId,
      ignoreRentalId: rental.id,
    });
    if (!free) return { error: "Tempoh sambungan tak tersedia." } as const;
    return { product, rental, durationType, now, endAt } as const;
  }

  const candidates = await tx.$queryRaw<CSTestProduct[]>`
    SELECT * FROM "CSTestProduct" WHERE enabled = true ORDER BY id`;
  let ordered = candidates;
  if (input.monthAuto) {
    ordered = candidates
      .filter((product) => product.priceMonthSen >= CS_MONTH_MIN_SEN)
      .sort((a, b) => a.priceMonthSen - b.priceMonthSen);
  } else {
    const durationType = planFor(Number(input.sen));
    if (!durationType) return { error: "Pelan belum disahkan." } as const;
    const sen = Number(input.sen);
    ordered = candidates.filter((product) => testPriceSen(product, durationType) === sen);
  }
  if (input.pinnedProductId) ordered = ordered.filter((product) => product.id === input.pinnedProductId);

  for (const candidate of ordered) {
    const durationType: DurationType = input.monthAuto ? "month" : planFor(Number(input.sen))!;
    const sen = input.monthAuto ? candidate.priceMonthSen : Number(input.sen);
    if (input.monthAuto && sen < CS_MONTH_MIN_SEN) continue;
    const endAt = rentalEndAt(now, durationType);
    const free = await testStockAvailable(tx, candidate.id, endAt, now, { ignoreOrderId: input.ignoreOrderId });
    if (!free) continue;
    const products = await tx.$queryRaw<CSTestProduct[]>`
      SELECT * FROM "CSTestProduct" WHERE id = ${candidate.id}`;
    const product = products[0];
    if (!product) continue;
    return { product, durationType, now, endAt } as const;
  }
  return { error: "Tiada akaun ujian tersedia untuk pelan ini." } as const;
}

export function isUniqueViolation(error: unknown) {
  if (!error || typeof error !== "object") return false;
  const record = error as { code?: string; meta?: { code?: string; target?: unknown } };
  if (record.code === "P2002") return true;
  if (record.meta?.code === "23505") return true;
  return error instanceof Error && /duplicate key|unique constraint/i.test(error.message);
}

export type CSIssuedAccount = {
  id: number;
  test: boolean;
  productId: number;
  passwordHash: string;
  emailHash: string;
  orderId: string | null;
  receiptId: number | null;
  createdAt: Date;
};

/** Store only credential hashes. Approval calls this; delivery compares against Product/CSTestProduct. */
export async function recordIssuedAccount(
  tx: Prisma.TransactionClient,
  input: {
    test: boolean;
    productId: number;
    password: string;
    email?: string;
    orderId?: string | null;
    receiptId?: number | null;
  },
) {
  const password = String(input.password ?? "").trim();
  if (!password) throw new Error("Cannot record an empty account password");
  const emailHash = String(input.email ?? "").trim() ? emailFingerprint(input.email) : "";
  const rows = await tx.$queryRaw<{ id: number }[]>`
    INSERT INTO "CSIssuedAccount" (test, "productId", "passwordHash", "emailHash", "orderId", "receiptId")
    VALUES (
      ${input.test}, ${input.productId}, ${credentialHash(password)}, ${emailHash},
      ${input.orderId ?? null}, ${input.receiptId ?? null}
    ) RETURNING id`;
  return rows[0];
}

export async function issuedAccountForOrder(db: CsDb, orderId: string) {
  const rows = await db.$queryRaw<CSIssuedAccount[]>`
    SELECT * FROM "CSIssuedAccount" WHERE "orderId" = ${orderId} LIMIT 1`;
  return rows[0] ?? null;
}

export function accountFingerprintMatches(
  issued: { passwordHash: string; emailHash: string },
  current: { password: string; email?: string },
) {
  if (!issued.passwordHash) return false;
  if (issued.passwordHash !== credentialHash(current.password)) return false;
  if (issued.emailHash && issued.emailHash !== emailFingerprint(current.email ?? "")) return false;
  return true;
}

export type CSRotationMapping = {
  productId: number;
  email: string;
  verifiedBy: string | null;
  verifiedAt: Date | null;
};

export async function setRotationMapping(
  db: CsDb,
  input: { productId: number; email: string; verifiedBy?: string | null; now?: Date },
) {
  const email = String(input.email ?? "").trim().toLowerCase();
  if (!email) throw new Error("Rotation mapping email is required");
  const now = input.now ?? new Date();
  const rows = await db.$queryRaw<CSRotationMapping[]>`
    INSERT INTO "CSRotationMapping" ("productId", email, "verifiedBy", "verifiedAt")
    VALUES (${input.productId}, ${email}, ${input.verifiedBy ?? null}, ${now})
    ON CONFLICT ("productId") DO UPDATE SET
      email = EXCLUDED.email, "verifiedBy" = EXCLUDED."verifiedBy", "verifiedAt" = EXCLUDED."verifiedAt"
    RETURNING *`;
  return rows[0];
}

export async function getRotationMapping(db: CsDb, productId: number) {
  const rows = await db.$queryRaw<CSRotationMapping[]>`
    SELECT * FROM "CSRotationMapping" WHERE "productId" = ${productId} LIMIT 1`;
  return rows[0] ?? null;
}

export async function isTestPhoneAllowed(db: CsDb, phone: string) {
  if (testPhoneAllowed(phone)) return true;
  const rows = await db.$queryRaw<{ testPhone: string }[]>`
    SELECT "testPhone" FROM "CSAllowedPhone" WHERE "testPhone" = ${phone} LIMIT 1`;
  return rows.length === 1;
}

export async function allowTestPhone(db: CsDb, phoneValue: unknown) {
  const phone = isValidCustomerPhone(phoneValue);
  if (!phone) throw new Error("Invalid test phone");
  const rows = await db.$queryRaw<{ testPhone: string; addedAt: Date }[]>`
    INSERT INTO "CSAllowedPhone" ("testPhone") VALUES (${phone})
    ON CONFLICT ("testPhone") DO UPDATE SET "testPhone" = EXCLUDED."testPhone"
    RETURNING *`;
  return rows[0];
}

export { CS_HOLD_MS, randomUUID };
