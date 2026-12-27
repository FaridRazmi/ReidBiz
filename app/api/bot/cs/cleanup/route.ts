import { ensureCsTables } from "@/lib/cs";
import { botAuthorized, jsonResponse } from "@/lib/receipts";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

/**
 * Drop receipt images after a decision or replacement, keeping them only for
 * active reviews and for 30 days after a decision for dispute checks.
 */
export async function POST(request: Request) {
  if (!botAuthorized(request)) return jsonResponse({ error: "unauthorized" }, 401);
  try {
    await ensureCsTables();
    const superseded = await prisma.$executeRaw`
      UPDATE "Receipt"
         SET "imageData" = NULL, "imageMime" = ''
       WHERE "imageData" IS NOT NULL AND status = 'superseded'
    `;
    const aged = await prisma.$executeRaw`
      UPDATE "Receipt"
         SET "imageData" = NULL, "imageMime" = ''
       WHERE "imageData" IS NOT NULL
         AND status IN ('approved', 'rejected')
         AND "createdAt" < now() - interval '30 days'
    `;
    return jsonResponse({ ok: true, superseded: Number(superseded), aged: Number(aged) });
  } catch (error) {
    console.error("receipt image cleanup failed", error);
    return jsonResponse({ error: "database unavailable" }, 503);
  }
}
