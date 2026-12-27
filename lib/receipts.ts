import { randomBytes, timingSafeEqual } from "node:crypto";
import { prisma } from "@/lib/prisma";

export const RECEIPT_TOKEN_RE = /^[a-f0-9]{32}$/;

const CREATE_RECEIPT_TABLE = `create table if not exists "Receipt" (
  "id" serial primary key,
  "token" text not null unique,
  "customerName" text not null default '',
  "customerPhone" text not null default '',
  "chatId" text not null default '',
  "amount" text not null default '',
  "message" text not null default '',
  "imageData" bytea,
  "imageMime" text not null default 'image/jpeg',
  "status" text not null default 'pending',
  "note" text not null default '',
  "reviewedAt" timestamptz,
  "notifiedAt" timestamptz,
  "claimToken" text,
  "claimUntil" timestamptz,
  "createdAt" timestamptz not null default now()
)`;

const ACCOUNT_MIGRATIONS = [
  `alter table "Receipt" add column if not exists "quotedSen" integer not null default 0`,
  `alter table "Product" add column if not exists "accountEmail" text not null default ''`,
  `alter table "Product" add column if not exists "accountPassword" text not null default ''`,
  `alter table "Product" add column if not exists "accountNote" text not null default ''`,
  `alter table "Receipt" add column if not exists "accountId" integer`,
  `alter table "Receipt" add column if not exists "accountName" text not null default ''`,
  `alter table "Receipt" add column if not exists "accountEmail" text not null default ''`,
  `alter table "Receipt" add column if not exists "accountPassword" text not null default ''`,
  `alter table "Receipt" add column if not exists "accountNote" text not null default ''`,
  `alter table "Receipt" add column if not exists "rentalId" integer`,
];

let tableChecked = false;

/**
 * Idempotent schema bootstrap: the project ships no Prisma migration runner in
 * production, so the first request that needs the table creates it. Mirrors
 * prisma/supabase_receipts.sql.
 */
export async function ensureReceiptTable(): Promise<void> {
  if (tableChecked) return;
  await prisma.$executeRawUnsafe(CREATE_RECEIPT_TABLE);
  await prisma.$executeRawUnsafe(
    `create index if not exists "Receipt_status_idx" on "Receipt" ("status")`,
  );
  for (const statement of ACCOUNT_MIGRATIONS) {
    await prisma.$executeRawUnsafe(statement);
  }
  tableChecked = true;
}

export function newReceiptToken(): string {
  return randomBytes(16).toString("hex");
}

export function sameSecret(
  given: string | null | undefined,
  expected: string | null | undefined,
): boolean {
  if (!given || !expected) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Bot-only endpoints accept the shared header secret; no cookie needed. */
export function botAuthorized(request: Request): boolean {
  return sameSecret(request.headers.get("x-bot-secret"), process.env.CS_BOT_SECRET);
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

export function digitsOnly(value: unknown): string {
  return String(value ?? "").replace(/\D/g, "");
}