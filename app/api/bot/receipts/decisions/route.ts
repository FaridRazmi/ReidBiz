import { prisma } from "@/lib/prisma";
import { botAuthorized, ensureReceiptTable, jsonResponse, newReceiptToken } from "@/lib/receipts";

export const dynamic = "force-dynamic";

const CLAIM_MS = 2 * 60 * 1000;

/**
 * Hands the WhatsApp bot every reviewed receipt that has not been announced to
 * the customer yet. Each row is leased with a short claim so two pollers never
 * message the same customer twice.
 */
export async function GET(request: Request) {
  if (!botAuthorized(request)) return jsonResponse({ error: "unauthorized" }, 401);

  const now = new Date();
  const stale = { OR: [{ claimUntil: null }, { claimUntil: { lt: now } }] };

  try {
    await ensureReceiptTable();
    const candidates = await prisma.receipt.findMany({
      where: {
        status: { in: ["approved", "rejected"] },
        notifiedAt: null,
        ...stale,
      },
      orderBy: { reviewedAt: "asc" },
      take: 20,
      select: {
        id: true,
        status: true,
        chatId: true,
        customerName: true,
        note: true,
        rentalId: true,
        accountId: true,
        accountName: true,
        accountEmail: true,
        accountPassword: true,
        accountNote: true,
      },
    });

    const claimed = [];
    for (const candidate of candidates) {
      if (candidate.rentalId && candidate.accountPassword) {
        const active = await prisma.rental.findFirst({
          where: { id: candidate.rentalId, productId: candidate.accountId ?? -1, status: "active",
            endAt: { gt: new Date() }, product: { accountPassword: candidate.accountPassword, accountEmail: candidate.accountEmail } },
          select: { id: true },
        });
        if (!active) {
          candidate.accountPassword = candidate.accountEmail = candidate.accountNote = "";
        }
      }
      const claimToken = newReceiptToken();
      const result = await prisma.receipt.updateMany({
        where: { id: candidate.id, notifiedAt: null, ...stale },
        data: { claimToken, claimUntil: new Date(Date.now() + CLAIM_MS) },
      });
      if (result.count === 1) claimed.push({ ...candidate, claimToken });
    }
    return jsonResponse({ receipts: claimed });
  } catch (error) {
    console.error("receipt decisions failed", error);
    return jsonResponse({ error: "database unavailable" }, 500);
  }
}