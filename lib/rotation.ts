import { prisma } from "@/lib/prisma";
import type { Prisma } from "@prisma/client";

// Never offer a password previously issued for this account, even after a rollback.
export async function issuedAccounts(db: Prisma.TransactionClient = prisma) {
  const rows = await db.$queryRaw<{ id: number }[]>`
    SELECT DISTINCT p.id FROM "Product" p JOIN "Receipt" r ON r."accountId" = p.id
    WHERE r.status = 'approved' AND r."rentalId" IS NOT NULL
      AND r."accountPassword" <> '' AND r."accountPassword" = p."accountPassword"`;
  return new Set(rows.map(row => row.id));
}
