import { prisma } from "@/lib/prisma";
import { botAuthorized, jsonResponse, newReceiptToken } from "@/lib/receipts";
import { accountFingerprintMatches, ensureCsTables, issuedAccountForOrder, lockCS } from "@/lib/cs";

export const dynamic = "force-dynamic";

const CLAIM_MS = 2 * 60 * 1000;
const CHAT_EMPTY = "Chat ID pelanggan tiada; serahan perlu disemak manual.";

type Row = {
  id: string;
  test: boolean;
  chatId: string;
  customerPhone: string;
  status: string;
  sen: number;
  productId: number | null;
  rentalId: number | null;
  extend: boolean;
  oldEnd: Date | null;
  newEnd: Date | null;
  receiptId: number;
  reviewedAt: Date | null;
  deliveryStatus: string;
};

type ReceiptRow = {
  id: number;
  token: string;
  status: string;
  chatId: string;
  customerName: string;
  amount: string;
  message: string;
  note: string;
  accountName: string;
  accountEmail: string;
  accountPassword: string;
  accountNote: string;
};

type TestProduct = { id: number; accountEmail: string; accountPassword: string; enabled: boolean };

async function audit(tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0], orderId: string | null, receiptId: number, action: string, reason: string) {
  await tx.$executeRaw`
    INSERT INTO "CSAudit" ("orderId", "receiptId", actor, action, reason)
    VALUES (${orderId}, ${receiptId}, 'bot', ${action}, ${reason})`;
}

async function blockDecision(
  tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0],
  order: Row,
  message: string,
  now: Date,
) {
  await tx.$executeRaw`
    UPDATE "CSOrder" SET "deliveryStatus" = 'failed', "deliveryError" = ${message},
      "deliveryUpdatedAt" = ${now}, "updatedAt" = ${now}
    WHERE id = ${order.id} AND "deliveryStatus" = 'pending'`;
  await tx.$executeRaw`
    UPDATE "Receipt" SET "notifiedAt" = ${now}, "claimToken" = NULL, "claimUntil" = NULL
    WHERE id = ${order.receiptId} AND "notifiedAt" IS NULL`;
  await audit(tx, order.id, order.receiptId, "delivery_blocked", message);
}

export async function GET(request: Request) {
  if (!botAuthorized(request)) return jsonResponse({ error: "unauthorized" }, 401);

  try {
    await ensureCsTables();
    const out = await prisma.$transaction(async (tx) => {
      await lockCS(tx);
      const now = new Date();
      const claimed: Record<string, unknown>[] = [];

      const stale = await tx.$queryRaw<{ id: string; receiptId: number }[]>`
        SELECT o.id, o."receiptId" FROM "CSOrder" o JOIN "Receipt" r ON r.id = o."receiptId"
        WHERE o."deliveryStatus" = 'sending' AND (r."claimUntil" IS NULL OR r."claimUntil" < ${now})
        FOR UPDATE OF o`;
      for (const row of stale) {
        await tx.$executeRaw`
          UPDATE "CSOrder" SET "deliveryStatus" = 'uncertain',
            "deliveryError" = 'Tiada keputusan bridge selepas lease tamat; semak telefon penerima.',
            "deliveryUpdatedAt" = ${now}, "updatedAt" = ${now}
          WHERE id = ${row.id} AND "deliveryStatus" = 'sending'`;
        await tx.$executeRaw`
          UPDATE "Receipt" SET "claimToken" = NULL, "claimUntil" = NULL,
            "notifiedAt" = COALESCE("notifiedAt", ${now}) WHERE id = ${row.receiptId}`;
        await audit(tx, row.id, row.receiptId, "delivery_uncertain", "bridge lease expired");
      }

      const orders = await tx.$queryRaw<Row[]>`
        SELECT o.* FROM "CSOrder" o JOIN "Receipt" r ON r.id = o."receiptId"
        WHERE o.status IN ('approved', 'rejected') AND o."deliveryStatus" = 'pending'
          AND r."notifiedAt" IS NULL AND (r."claimToken" IS NULL OR r."claimUntil" < ${now})
          AND r.status = o.status
        ORDER BY o."reviewedAt" ASC NULLS LAST, o.id ASC LIMIT 20
        FOR UPDATE OF o`;

      for (const order of orders) {
        const receipt = await tx.receipt.findUnique({ where: { id: order.receiptId } });
        if (!receipt) continue;
        if (receipt.status !== order.status || receipt.notifiedAt) continue;
        const chatId = String(order.chatId || receipt.chatId || "").trim();
        if (!chatId) {
          await blockDecision(tx, order, CHAT_EMPTY, now);
          continue;
        }

        const payload: Record<string, unknown> = {
          id: receipt.id,
          orderId: order.id,
          status: order.status,
          test: order.test,
          chatId,
          customerName: receipt.customerName,
          note: receipt.note || "",
          reason: receipt.note || "",
          extend: order.extend,
          amountSen: order.sen,
          newEnd: order.newEnd,
          oldEnd: order.oldEnd,
        };

        if (order.status === "approved") {
          const issued = await issuedAccountForOrder(tx, order.id);
          if (order.test) {
            if (order.productId == null) {
              await blockDecision(tx, order, "Akaun ujian tidak ditemui; semak manual.", now);
              continue;
            }
            const products = await tx.$queryRaw<TestProduct[]>`
              SELECT id, "accountEmail", "accountPassword", enabled FROM "CSTestProduct" WHERE id = ${order.productId}`;
            const product = products[0];
            if (!product || !product.enabled || !product.accountEmail.trim() || !product.accountPassword.trim()) {
              await blockDecision(tx, order, "Akaun ujian tidak tersedia; semak manual.", now);
              continue;
            }
            if (!issued || !accountFingerprintMatches(issued, { password: product.accountPassword, email: product.accountEmail })) {
              await blockDecision(tx, order, "Kredensial akaun ujian berubah; semak manual.", now);
              continue;
            }
            payload.accountName = "Akaun ujian";
            payload.accountEmail = order.extend ? "" : product.accountEmail.trim();
            payload.accountPassword = order.extend ? "" : product.accountPassword.trim();
            payload.accountNote = "";
          } else {
            if (order.rentalId == null || order.productId == null) {
              await blockDecision(tx, order, "Sewaan tidak terikat; semak manual.", now);
              continue;
            }
            const rental = await tx.rental.findUnique({ where: { id: order.rentalId } });
            const product = await tx.product.findUnique({ where: { id: order.productId } });
            const active = Boolean(rental && rental.productId === order.productId &&
              rental.customerPhone === order.customerPhone && rental.status === "active" &&
              rental.endAt.getTime() > now.getTime() && product && product.accountEmail.trim() &&
              product.accountPassword.trim());
            if (!active || !rental || !product) {
              await blockDecision(tx, order, "Sewa tidak aktif atau akaun ditukar; semak manual.", now);
              continue;
            }
            if (!issued || !accountFingerprintMatches(issued, { password: product.accountPassword, email: product.accountEmail })) {
              await blockDecision(tx, order, "Butiran akaun berubah; semak manual sebelum hantar.", now);
              continue;
            }
            payload.accountName = product.name;
            payload.accountEmail = order.extend ? "" : product.accountEmail.trim();
            payload.accountPassword = order.extend ? "" : product.accountPassword.trim();
            payload.accountNote = order.extend
              ? `Sambungan hingga ${(order.newEnd ?? new Date()).toLocaleString("en-GB", {
                  timeZone: "Asia/Kuala_Lumpur", dateStyle: "short", timeStyle: "short",
                })} MYT`
              : product.accountNote.trim();
          }
        }

        const claimToken = newReceiptToken();
        const moved = await tx.$queryRaw<{ id: string }[]>`
          UPDATE "CSOrder" SET "deliveryStatus" = 'sending', "deliveryUpdatedAt" = ${now}, "updatedAt" = ${now}
          WHERE id = ${order.id} AND "receiptId" = ${receipt.id} AND "deliveryStatus" = 'pending'
            AND status = ${order.status}
          RETURNING id`;
        if (moved.length !== 1) continue;
        const leased = await tx.receipt.updateMany({
          where: {
            id: receipt.id,
            notifiedAt: null,
            OR: [{ claimToken: null }, { claimUntil: { lt: now } }],
          },
          data: { claimToken, claimUntil: new Date(now.getTime() + CLAIM_MS) },
        });
        if (leased.count !== 1) throw new Error("receipt claim lost");
        claimed.push({ ...payload, claimToken });
      }

      // An unlinked rejection can still be announced safely; unlinked approvals never get credentials.
      const legacy = await tx.$queryRaw<ReceiptRow[]>`
        SELECT r.id, r.token, r.status, r."chatId", r."customerName", r.amount, r.message, r.note
        FROM "Receipt" r
        WHERE r.status = 'rejected' AND r."notifiedAt" IS NULL
          AND (r."claimToken" IS NULL OR r."claimUntil" < ${now})
          AND NOT EXISTS (SELECT 1 FROM "CSOrder" o WHERE o."receiptId" = r.id)
        ORDER BY r."reviewedAt" ASC NULLS LAST LIMIT 20 FOR UPDATE OF r`;
      for (const receipt of legacy) {
        const chatId = String(receipt.chatId || "").trim();
        if (!chatId) {
          await tx.$executeRaw`
            UPDATE "Receipt" SET "notifiedAt" = ${now}, "claimToken" = NULL, "claimUntil" = NULL
            WHERE id = ${receipt.id} AND "notifiedAt" IS NULL`;
          continue;
        }
        const claimToken = newReceiptToken();
        const rented = await tx.receipt.updateMany({
          where: { id: receipt.id, notifiedAt: null, OR: [{ claimToken: null }, { claimUntil: { lt: now } }] },
          data: { claimToken, claimUntil: new Date(now.getTime() + CLAIM_MS) },
        });
        if (rented.count !== 1) continue;
        claimed.push({
          id: receipt.id,
          orderId: null,
          status: "rejected",
          test: false,
          chatId,
          customerName: receipt.customerName,
          note: receipt.note || "",
          reason: receipt.note || "",
          claimToken,
        });
      }

      return claimed;
    });
    return jsonResponse({ receipts: out });
  } catch (error) {
    console.error("receipt decisions failed", error);
    return jsonResponse({ error: "database unavailable" }, 500);
  }
}