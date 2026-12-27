import { prisma } from "@/lib/prisma";
import { botAuthorized, jsonResponse } from "@/lib/receipts";
import { ensureCsTables, lockCS } from "@/lib/cs";
import { resolveDeliveryStatus } from "@/lib/cs-ledger";

export const dynamic = "force-dynamic";

type Body = {
  id?: unknown;
  orderId?: unknown;
  claimToken?: unknown;
  deliveryStatus?: unknown;
  messageId?: unknown;
  error?: unknown;
};

function clean(value: unknown, max: number): string {
  return String(value ?? "").trim().slice(0, max);
}

export async function POST(request: Request) {
  if (!botAuthorized(request)) return jsonResponse({ error: "unauthorized" }, 401);

  let body: Body;
  try {
    body = (await request.json()) as Body;
  } catch {
    return jsonResponse({ error: "invalid json" }, 400);
  }

  const id = Number(body.id);
  const claimToken = clean(body.claimToken, 128);
  const orderId = body.orderId == null ? "" : clean(body.orderId, 100);
  // Legacy pollers sent no status. A bridge call without a recorded message ID is uncertain, never retried automatically.
  const requested = body.deliveryStatus == null ? "uncertain" : clean(body.deliveryStatus, 20);
  const messageId = clean(body.messageId, 200);
  const errorText = clean(body.error, 500);
  if (!Number.isInteger(id) || id <= 0 || !claimToken) {
    return jsonResponse({ error: "id and claimToken required" }, 400);
  }
  const allowed = ["bridge_accepted", "uncertain", "failed"];
  if (!allowed.includes(requested)) {
    return jsonResponse({ error: "invalid deliveryStatus" }, 400);
  }
  const status = resolveDeliveryStatus(requested, messageId);
  const ledgerError = status === "failed" && !errorText ? "Bridge menolak penghantaran." : errorText;
  const savedError = status === "uncertain" && !messageId
    ? [ledgerError, "Message ID tiada; semak telefon penerima."].filter(Boolean).join(" ")
    : ledgerError;

  try {
    await ensureCsTables();
    const result = await prisma.$transaction(async (tx) => {
      await lockCS(tx);
      const receipt = await tx.receipt.findUnique({ where: { id } });
      if (!receipt) return { ok: false, error: "not found" };
      if (receipt.notifiedAt || receipt.claimToken !== claimToken) {
        const done = receipt.notifiedAt != null && receipt.claimToken == null;
        return done ? { ok: true, already: true } : { ok: false, error: "claim lost" };
      }
      const now = new Date();
      const orders = await tx.$queryRaw<{ id: string; deliveryStatus: string; orderId: string | null }[]>`
        SELECT o.id, o."deliveryStatus", o.id AS "orderId" FROM "CSOrder" o
        WHERE o."receiptId" = ${receipt.id} LIMIT 1 FOR UPDATE`;
      const order = orders[0];
      if (order) {
        if (orderId && orderId !== order.id) return { ok: false, error: "order mismatch" };
        if (order.deliveryStatus === "delivered" || ["bridge_accepted", "uncertain", "failed"].includes(order.deliveryStatus)) {
          return { ok: true, already: true };
        }
        if (order.deliveryStatus !== "sending") return { ok: false, error: "not sending" };
        const updated = await tx.$queryRaw<{ id: string }[]>`
          UPDATE "CSOrder" SET "deliveryStatus" = ${status}, "deliveryMessageId" = ${messageId || null},
            "deliveryError" = ${savedError}, "deliveryUpdatedAt" = ${now}, "updatedAt" = ${now}
          WHERE id = ${order.id} AND "deliveryStatus" = 'sending' AND "receiptId" = ${receipt.id}
          RETURNING id`;
        if (updated.length !== 1) return { ok: false, error: "state changed" };
        await tx.$executeRaw`
          INSERT INTO "CSAudit" ("orderId", "receiptId", actor, action, reason)
          VALUES (${order.id}, ${receipt.id}, 'bot', ${status === "bridge_accepted" ? "delivery_bridge_accepted" : status === "uncertain" ? "delivery_uncertain" : "delivery_failed"}, ${savedError})`;
      }
      await tx.receipt.updateMany({
        where: { id: receipt.id, claimToken, notifiedAt: null },
        data: { notifiedAt: now, claimToken: null, claimUntil: null },
      });
      return { ok: true };
    });
    return jsonResponse(result, result.ok ? 200 : 409);
  } catch (error) {
    console.error("receipt notified failed", error);
    return jsonResponse({ error: "database unavailable" }, 500);
  }
}
