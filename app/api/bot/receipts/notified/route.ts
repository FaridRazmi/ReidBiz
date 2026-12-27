import { prisma } from "@/lib/prisma";
import { botAuthorized, jsonResponse } from "@/lib/receipts";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  if (!botAuthorized(request)) return jsonResponse({ error: "unauthorized" }, 401);

  let body: { id?: unknown; claimToken?: unknown };
  try {
    body = (await request.json()) as { id?: unknown; claimToken?: unknown };
  } catch {
    return jsonResponse({ error: "invalid json" }, 400);
  }

  const id = Number(body.id);
  const claimToken = String(body.claimToken ?? "");
  if (!Number.isInteger(id) || id <= 0 || !claimToken) {
    return jsonResponse({ error: "id and claimToken required" }, 400);
  }

  try {
    const result = await prisma.receipt.updateMany({
      where: { id, claimToken, notifiedAt: null },
      data: { notifiedAt: new Date(), claimToken: null, claimUntil: null },
    });
    return jsonResponse({ ok: result.count === 1 });
  } catch (error) {
    console.error("receipt notified failed", error);
    return jsonResponse({ error: "database unavailable" }, 500);
  }
}
