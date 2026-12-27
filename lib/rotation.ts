import { prisma } from "@/lib/prisma";
import type { Prisma, PrismaClient } from "@prisma/client";
import { credentialHash } from "@/lib/cs-core";
import { ensureCsTables } from "@/lib/cs";

// Legacy receipts still carry plaintext snapshots; new CS receipts use CSIssuedAccount hashes only.
export async function issuedAccounts(db: Prisma.TransactionClient | PrismaClient = prisma) {
  await ensureCsTables();
  const legacy = await db.$queryRaw<{ id: number }[]>`
    SELECT DISTINCT p.id FROM "Product" p JOIN "Receipt" r ON r."accountId" = p.id
    WHERE r.status = 'approved' AND r."rentalId" IS NOT NULL
      AND r."accountPassword" <> '' AND r."accountPassword" = p."accountPassword"`;
  const issued = new Set(legacy.map((row) => row.id));

  const rows = await db.$queryRaw<{ id: number; currentPassword: string; passwordHash: string }[]>`
    SELECT DISTINCT p.id, p."accountPassword" AS "currentPassword", i."passwordHash"
    FROM "Product" p
    JOIN "CSIssuedAccount" i ON i."productId" = p.id AND i.test = false
    WHERE i."passwordHash" <> ''`;
  for (const row of rows) {
    if (credentialHash(row.currentPassword) === row.passwordHash) issued.add(row.id);
  }
  return issued;
}
