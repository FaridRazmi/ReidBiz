import { prisma } from "@/lib/prisma";
import { botAuthorized, jsonResponse } from "@/lib/receipts";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  if (!botAuthorized(request)) return jsonResponse({ error: "unauthorized" }, 401);
  try {
    const due = await prisma.$queryRaw`
      SELECT DISTINCT ON (p.id) p.id, r."rentalId", p."accountEmail" AS email
      FROM "Product" p JOIN "User" u ON u.id = p."userId"
      JOIN "Receipt" r ON r."accountId" = p.id
      JOIN "Rental" t ON t.id = r."rentalId" AND t."productId" = p.id
      WHERE u.username = 'owner' AND p."isRentable" AND r.status = 'approved'
        AND p."accountPassword" <> '' AND r."accountPassword" = p."accountPassword"
        AND p."accountEmail" = r."accountEmail" AND t."endAt" <= (now() AT TIME ZONE 'UTC')
        AND NOT EXISTS (SELECT 1 FROM "Rental" a WHERE a."productId" = p.id
          AND a.status = 'active' AND a."endAt" > (now() AT TIME ZONE 'UTC'))
      ORDER BY p.id, t."endAt" DESC, r.id DESC`;
    return jsonResponse({ due });
  } catch {
    return jsonResponse({ error: "database unavailable" }, 503);
  }
}
