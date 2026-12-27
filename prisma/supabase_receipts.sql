-- Receipt review table for the WhatsApp customer-service bot.
-- Run once in the Supabase SQL editor (or `npx prisma db push` with DATABASE_URL set).

create table if not exists "Receipt" (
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
  "accountId" integer,
  "accountName" text not null default '',
  "accountEmail" text not null default '',
  "accountPassword" text not null default '',
  "accountNote" text not null default '',
  "rentalId" integer,
  "reviewedAt" timestamptz,
  "notifiedAt" timestamptz,
  "claimToken" text,
  "claimUntil" timestamptz,
  "createdAt" timestamptz not null default now()
);

create index if not exists "Receipt_status_idx" on "Receipt" ("status");
alter table "Receipt" add column if not exists "quotedSen" integer not null default 0;
