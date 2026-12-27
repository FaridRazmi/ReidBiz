import { prisma } from "@/lib/prisma";
import { botAuthorized, jsonResponse } from "@/lib/receipts";
import { accountFingerprintMatches, ensureCsTables } from "@/lib/cs";

export const dynamic = "force-dynamic";

type DueRow = {
  id: number;
  rentalId: number;
  email: string;
  passwordHash: string;
  emailHash: string;
  currentEmail: string;
  currentPassword: string;
};

export async function GET(request: Request) {
  if (!botAuthorized(request)) return jsonResponse({ error: "unauthorized" }, 401);
  try {
    await ensureCsTables();
    // Only delivered, approved live orders with an expired rental, no newer active rental,
    // an owner-confirmed product/email mapping, and an unchanged issued password hash.
    const rows = await prisma.$queryRaw<DueRow[]>`
      SELECT DISTINCT ON (p.id)
        p.id,
        o."rentalId",
        m.email,
        i."passwordHash",
        i."emailHash",
        p."accountEmail" AS "currentEmail",
        p."accountPassword" AS "currentPassword"
      FROM "CSOrder" o
      JOIN "Product" p ON p.id = o."productId"
      JOIN "User" u ON u.id = p."userId"
      JOIN "Rental" t ON t.id = o."rentalId" AND t."productId" = p.id
      JOIN "CSIssuedAccount" i ON i."orderId" = o.id
      JOIN "CSRotationMapping" m ON m."productId" = p.id
      WHERE NOT o.test
        AND o.status = 'approved'
        AND o."deliveryStatus" = 'delivered'
        AND u.username = 'owner'
        AND p."isRentable"
        AND lower(m.email) = lower(p."accountEmail")
        AND t."endAt" <= (now() AT TIME ZONE 'UTC')
        AND NOT EXISTS (
          SELECT 1 FROM "Rental" a
          WHERE a."productId" = p.id AND a.status = 'active'
            AND a."endAt" > (now() AT TIME ZONE 'UTC')
        )
      ORDER BY p.id, t."endAt" DESC, o."reviewedAt" DESC NULLS LAST, o."createdAt" DESC`;
    const due = rows
      .filter((row) => accountFingerprintMatches(row, { password: row.currentPassword, email: row.currentEmail }))
      .map((row) => ({ id: row.id, rentalId: row.rentalId, email: row.email, verified: true }));
    return jsonResponse({ due });
  } catch {
    return jsonResponse({ error: "database unavailable" }, 503);
  }
}
