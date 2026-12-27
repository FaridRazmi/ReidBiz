"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { SESSION_COOKIE, authEnabled, verifySessionToken } from "@/lib/session";
import { RECEIPT_TOKEN_RE } from "@/lib/receipts";
import { matchReceipt, planFor } from "@/lib/receipt-plan";
import { priceForProduct, rentalEndAt, type DurationType } from "@/lib/rental";
import {
  accountFingerprintMatches,
  credentialHash,
  emailFingerprint,
  ensureCsTables,
  issuedAccountForOrder,
  lockCS,
  normalizeBankRef,
  recordIssuedAccount,
  testPriceSen,
} from "@/lib/cs";
import { issuedAccounts } from "@/lib/rotation";
import { extensionShift, formatRinggit, parseRinggitSen, validBankRef } from "@/lib/cs-ledger";
import type { Prisma } from "@prisma/client";

export type ReceiptActionState = { error?: string };

type OrderRow = {
  id: string;
  test: boolean;
  customerPhone: string;
  chatId: string;
  status: string;
  sen: number;
  productId: number | null;
  rentalId: number | null;
  extend: boolean;
  oldEnd: Date | null;
  newEnd: Date | null;
  receiptId: number | null;
  bankRef: string | null;
  verifiedSen: number | null;
  reviewedAt: Date | null;
  deliveryStatus: string;
  deliveryMessageId: string | null;
};

type TestProduct = {
  id: number;
  name: string;
  accountEmail: string;
  accountPassword: string;
  accountNote: string;
  price3hSen: number;
  priceDaySen: number;
  priceWeekSen: number;
  priceMonthSen: number;
  enabled: boolean;
  issued: boolean;
  accountExpiryDate: Date | null;
};

type TestRental = { id: number; productId: number; customerPhone: string; status: string; startAt: Date; endAt: Date };

class Rollback extends Error {}

async function requireOwner(): Promise<boolean> {
  if (!authEnabled()) return false;
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!(await verifySessionToken(token))) return false;
  const owner = await prisma.user.findUnique({
    where: { username: "owner" },
    select: { isActive: true, isStaff: true, isSuperuser: true },
  });
  return Boolean(owner?.isActive && owner.isStaff && owner.isSuperuser);
}

async function audit(
  tx: Prisma.TransactionClient,
  orderId: string | null,
  receiptId: number,
  actor: string,
  action: string,
  reason: string,
): Promise<void> {
  await tx.$executeRaw`
    INSERT INTO "CSAudit" ("orderId", "receiptId", actor, action, reason)
    VALUES (${orderId}, ${receiptId}, ${actor}, ${action}, ${reason})`;
}

function asOf(value: Date | string | null | undefined): Date | null {
  return value == null ? null : value instanceof Date ? value : new Date(value);
}

async function reserveReference(
  tx: Prisma.TransactionClient,
  order: OrderRow,
  ref: string,
): Promise<string | null> {
  if (order.bankRef && order.bankRef !== ref) return "Rujukan transaksi telah direkodkan untuk pesanan ini.";
  const other = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "CSOrder" WHERE "bankRef" = ${ref} AND id <> ${order.id} AND test = ${order.test} LIMIT 1`;
  if (other.length) return "Rujukan transaksi ini sudah digunakan untuk pesanan lain.";
  return null;
}

function liveEligible(
  product: {
    id: number;
    userId: number;
    isRentable: boolean;
    quantity: number;
    accountEmail: string;
    accountPassword: string;
    accountExpiryDate: Date | null;
    rentalPrice3h: unknown;
    rentalPriceDay: unknown;
    rentalPriceWeek: unknown;
    rentalPriceMonth: unknown;
  },
  ownerId: number,
  duration: DurationType,
  sen: number,
  start: Date,
  end: Date,
): boolean {
  if (product.userId !== ownerId || !product.isRentable || product.quantity < 1) return false;
  if (!product.accountEmail.trim() || !product.accountPassword.trim()) return false;
  if (product.accountExpiryDate && product.accountExpiryDate.getTime() < end.getTime()) return false;
  if (duration === "month" && Math.round(priceForProduct(product, duration) * 100) !== sen) return false;
  return start.getTime() < end.getTime();
}

async function lockLiveProduct(tx: Prisma.TransactionClient, id: number) {
  await tx.$queryRaw`SELECT id FROM "Product" WHERE id = ${id} FOR UPDATE`;
  return tx.product.findUnique({ where: { id } });
}

async function rentalConflict(
  tx: Prisma.TransactionClient,
  productId: number,
  start: Date,
  end: Date,
  excludeId: number,
  now: Date,
): Promise<boolean> {
  return (await tx.rental.count({
    where: {
      productId,
      id: { not: excludeId },
      status: "active",
      startAt: { lt: end },
      endAt: { gt: now },
    },
  })) > 0;
}

async function approveInTx(
  tx: Prisma.TransactionClient,
  receiptId: number,
  order: OrderRow,
  receipt: {
    id: number;
    token: string;
    customerName: string;
    amount: string;
    quotedSen: number;
  },
  input: { sen: number; ref: string },
  now: Date,
  actor: string,
): Promise<ReceiptActionState> {
  if (order.status !== "review" && order.status !== "exception") {
    return { error: "Pesanan ini belum sedia untuk kelulusan atau sudah diputuskan." };
  }
  const duration = planFor(order.sen);
  if (!duration || order.sen <= 0) return { error: "Pelan pesanan tidak sah." };
  const refError = await reserveReference(tx, order, input.ref);
  if (refError) return { error: refError };

  let matchedLiveProductId: number | null = null;
  if (!order.test) {
    const matched = await matchReceipt(
      {
        id: receipt.id,
        quotedSen: order.sen,
        amount: receipt.amount,
        rentalId: order.extend ? order.rentalId : null,
        customerPhone: order.customerPhone,
      },
      tx,
      { id: order.id, test: false, productId: order.productId ?? undefined, rentalId: order.rentalId },
    );
    if ("error" in matched && matched.error) {
      return approveException(tx, order, receiptId, input, now, actor, matched.error);
    }
    if (!("product" in matched)) {
      return approveException(tx, order, receiptId, input, now, actor, "Akaun tidak dapat dipadankan. Selesaikan secara manual.");
    }
    matchedLiveProductId = matched.product.id;
  }

  const customerName = receipt.customerName || "Pelanggan";
  let productId: number;
  let rentalId: number;
  let oldEnd: Date | null = asOf(order.oldEnd);
  let newEnd: Date;
  let liveProduct: Awaited<ReturnType<typeof lockLiveProduct>> = null;
  let testProduct: TestProduct | null = null;

  if (order.test) {
    if (order.extend) {
      const rentalRows = order.rentalId == null
        ? await tx.$queryRaw<TestRental[]>`
            SELECT * FROM "CSTestRental" WHERE "customerPhone" = ${order.customerPhone}
              AND status = 'active' AND "endAt" > ${now} ORDER BY id DESC LIMIT 1 FOR UPDATE`
        : await tx.$queryRaw<TestRental[]>`
            SELECT * FROM "CSTestRental" WHERE id = ${order.rentalId} FOR UPDATE`;
      const rental = rentalRows[0];
      if (!rental || rental.status !== "active" || rental.customerPhone !== order.customerPhone || rental.endAt.getTime() <= now.getTime()) {
        return { error: "Sewaan ujian aktif tak dapat dipadankan." };
      }
      await tx.$queryRaw`SELECT id FROM "CSTestProduct" WHERE id = ${rental.productId} FOR UPDATE`;
      const products = await tx.$queryRaw<TestProduct[]>`SELECT * FROM "CSTestProduct" WHERE id = ${rental.productId}`;
      testProduct = products[0] ?? null;
      if (!testProduct || !testProduct.enabled || !testProduct.accountEmail.trim() || !testProduct.accountPassword.trim() ||
          testPriceSen(testProduct, duration) !== order.sen) {
        return { error: "Akaun ujian tidak tersedia untuk pelan ini." };
      }
      oldEnd = asOf(order.oldEnd) ?? rental.endAt;
      if (rental.endAt.getTime() !== oldEnd.getTime()) return { error: "Sewaan ujian telah berubah. Muat semula." };
      newEnd = asOf(order.newEnd) ?? rentalEndAt(oldEnd, duration);
      if (testProduct.accountExpiryDate && testProduct.accountExpiryDate.getTime() < newEnd.getTime()) {
        return { error: "Akaun ujian tamat tempoh. Pilih akaun lain." };
      }
      const clash = await tx.$queryRaw<{ id: number }[]>`
        SELECT id FROM "CSTestRental" WHERE "productId" = ${testProduct.id} AND id <> ${rental.id}
          AND status = 'active' AND "startAt" < ${newEnd} AND "endAt" > ${now} LIMIT 1`;
      if (clash.length) return { error: "Akaun ujian sedang digunakan." };
      productId = testProduct.id;
      rentalId = rental.id;
    } else {
      if (order.productId != null) {
        await tx.$queryRaw`SELECT id FROM "CSTestProduct" WHERE id = ${order.productId} FOR UPDATE`;
        const rows = await tx.$queryRaw<TestProduct[]>`SELECT * FROM "CSTestProduct" WHERE id = ${order.productId}`;
        testProduct = rows[0] ?? null;
      } else {
        const rows = await tx.$queryRaw<TestProduct[]>`
          SELECT * FROM "CSTestProduct" WHERE enabled = true ORDER BY id ASC FOR UPDATE`;
        testProduct = rows.find((row) => !row.issued && testPriceSen(row, duration) === order.sen) ?? null;
      }
      newEnd = rentalEndAt(now, duration);
      if (!testProduct || !testProduct.enabled || testProduct.issued ||
          testPriceSen(testProduct, duration) !== order.sen ||
          !testProduct.accountEmail.trim() || !testProduct.accountPassword.trim()) {
        return approveException(tx, order, receiptId, input, now, actor, "Tiada akaun ujian tersedia. Semak stok manual.");
      }
      const used = await tx.$queryRaw<{ id: number }[]>`
        SELECT id FROM "CSIssuedAccount" WHERE test = true AND "productId" = ${testProduct.id}
          AND "passwordHash" = ${credentialHash(testProduct.accountPassword)}
          AND ("emailHash" = '' OR "emailHash" = ${emailFingerprint(testProduct.accountEmail)}) LIMIT 1`;
      if (used.length) {
        return approveException(tx, order, receiptId, input, now, actor, "Akaun ujian pernah diagihkan. Pilih akaun lain.");
      }
      if (testProduct.accountExpiryDate && testProduct.accountExpiryDate.getTime() < newEnd.getTime()) {
        return approveException(tx, order, receiptId, input, now, actor, "Akaun ujian tamat tempoh. Semak stok manual.");
      }
      const clash = await tx.$queryRaw<{ id: number }[]>`
        SELECT id FROM "CSTestRental" WHERE "productId" = ${testProduct.id}
          AND status = 'active' AND "startAt" < ${newEnd} AND "endAt" > ${now} LIMIT 1`;
      if (clash.length) return approveException(tx, order, receiptId, input, now, actor, "Akaun ujian sedang digunakan.");
      const claimed = await tx.$queryRaw<{ id: number }[]>`
        UPDATE "CSTestProduct" SET issued = true WHERE id = ${testProduct.id} AND issued = false RETURNING id`;
      if (claimed.length !== 1) throw new Rollback("Akaun ujian telah diagihkan.");
      const created = await tx.$queryRaw<{ id: number }[]>`
        INSERT INTO "CSTestRental" ("productId", "customerPhone", "chatId", "durationType", status, "startAt", "endAt")
        VALUES (${testProduct.id}, ${order.customerPhone}, ${order.chatId || receipt.token}, ${duration}, 'active', ${now}, ${newEnd})
        RETURNING id`;
      productId = testProduct.id;
      rentalId = created[0]?.id ?? 0;
      if (!rentalId) throw new Rollback("Sewaan ujian gagal dicipta.");
    }
  } else if (order.extend) {
    if (order.rentalId == null) return { error: "Sewaan asal tiada." };
    const pre = await tx.rental.findUnique({ where: { id: order.rentalId } });
    if (!pre) return { error: "Sewaan asal tiada." };
    liveProduct = await lockLiveProduct(tx, pre.productId);
    const locked = await tx.$queryRaw<{ id: number }[]>`
      SELECT id FROM "Rental" WHERE id = ${order.rentalId} FOR UPDATE`;
    if (!locked.length) return { error: "Sewaan asal tiada." };
    const rental = await tx.rental.findUnique({ where: { id: order.rentalId } });
    if (!liveProduct || !rental || liveProduct.userId !== pre.userId) return { error: "Akaun sambungan tiada." };
    const owner = await tx.user.findUnique({ where: { username: "owner" }, select: { id: true } });
    if (!owner || liveProduct.userId !== owner.id || rental.productId !== liveProduct.id ||
        rental.customerPhone !== order.customerPhone || rental.status !== "active" ||
        rental.endAt.getTime() <= now.getTime()) {
      return { error: "Sewaan aktif tak dapat dipadankan. Semak dengan admin." };
    }
    oldEnd = asOf(order.oldEnd) ?? rental.endAt;
    if (rental.endAt.getTime() !== oldEnd.getTime()) return { error: "Sewaan telah berubah. Muat semula." };
    newEnd = asOf(order.newEnd) ?? rentalEndAt(oldEnd, duration);
    if (!liveEligible(liveProduct, owner.id, duration, order.sen, oldEnd, newEnd)) {
      return { error: "Akaun sambungan tidak layak untuk tempoh ini." };
    }
    if (await rentalConflict(tx, liveProduct.id, oldEnd, newEnd, rental.id, now)) {
      return { error: "Tempoh sambungan bertindih dengan sewaan lain." };
    }
    const changed = await tx.rental.updateMany({
      where: { id: rental.id, productId: liveProduct.id, customerPhone: order.customerPhone, status: "active", endAt: oldEnd },
      data: { endAt: newEnd, price: { increment: order.sen / 100 } },
    });
    if (changed.count !== 1) throw new Rollback("Sewaan telah berubah. Muat semula.");
    productId = liveProduct.id;
    rentalId = rental.id;
  } else {
    liveProduct = matchedLiveProductId == null ? null : await lockLiveProduct(tx, matchedLiveProductId);
    if (!liveProduct) {
      return approveException(tx, order, receiptId, input, now, actor, "Tiada akaun tersedia. Bayaran disahkan, selesaikan secara manual.");
    }
    newEnd = rentalEndAt(now, duration);
    if (liveProduct.accountExpiryDate && liveProduct.accountExpiryDate.getTime() < newEnd.getTime()) {
      return approveException(tx, order, receiptId, input, now, actor, "Akaun tamat tempoh. Semak stok manual.");
    }
    oldEnd = null;
    const reused = await issuedAccounts(tx);
    if (reused.has(liveProduct.id) || await rentalConflict(tx, liveProduct.id, now, newEnd, -1, now)) {
      return approveException(tx, order, receiptId, input, now, actor, "Akaun tidak lagi tersedia. Selesaikan secara manual.");
    }
    const rental = await tx.rental.create({
      data: {
        userId: liveProduct.userId,
        productId: liveProduct.id,
        customerName,
        customerPhone: order.customerPhone,
        durationType: duration,
        startAt: now,
        endAt: newEnd,
        price: order.sen / 100,
        originalPrice: priceForProduct(liveProduct, duration) > 0 ? priceForProduct(liveProduct, duration) : null,
        isPromo: priceForProduct(liveProduct, duration) > order.sen / 100,
        status: "active",
      },
    });
    productId = liveProduct.id;
    rentalId = rental.id;
  }

  const issuedProduct = testProduct ?? liveProduct;
  if (!issuedProduct || !issuedProduct.accountEmail.trim() || !issuedProduct.accountPassword.trim()) {
    throw new Rollback("Akaun tidak mempunyai kredensial untuk direkodkan.");
  }
  await recordIssuedAccount(tx, {
    test: order.test,
    productId,
    password: issuedProduct.accountPassword,
    email: issuedProduct.accountEmail,
    orderId: order.id,
    receiptId,
  });

  const updated = await tx.$queryRaw<{ id: string }[]>`
    UPDATE "CSOrder" SET status = 'approved', "productId" = ${productId}, "rentalId" = ${rentalId},
      "oldEnd" = ${oldEnd}, "newEnd" = ${newEnd}, "bankRef" = ${input.ref}, "verifiedSen" = ${order.sen},
      "reviewedBy" = ${actor}, "reviewedAt" = ${now}, "deliveryStatus" = 'pending',
      "deliveryMessageId" = NULL, "deliveredAt" = NULL, "deliveryUpdatedAt" = ${now},
      "deliveryError" = '', reason = '', "updatedAt" = ${now}
    WHERE id = ${order.id} AND "receiptId" = ${receiptId} AND status IN ('review', 'exception')
      AND ("bankRef" IS NULL OR "bankRef" = ${input.ref})
    RETURNING id`;
  if (updated.length !== 1) throw new Rollback("Pesanan telah berubah. Muat semula.");

  const claimed = await tx.receipt.updateMany({
    where: { id: receiptId, status: "pending" },
    data: {
      status: "approved", note: "", reviewedAt: now,
      accountId: order.test ? null : productId,
      accountName: "",
      accountEmail: "", accountPassword: "", accountNote: "",
      rentalId: order.test ? null : rentalId,
    },
  });
  if (claimed.count !== 1) throw new Rollback("Resit telah disemak.");
  await audit(tx, order.id, receiptId, actor, "approved", `${formatRinggit(order.sen)} ${input.ref}`);
  return {};
}

async function approveException(
  tx: Prisma.TransactionClient,
  order: OrderRow,
  receiptId: number,
  input: { sen: number; ref: string },
  now: Date,
  actor: string,
  message: string,
): Promise<ReceiptActionState> {
  const row = await tx.$queryRaw<{ id: string }[]>`
    UPDATE "CSOrder" SET status = 'exception', "bankRef" = ${input.ref}, "verifiedSen" = ${order.sen},
      "reviewedBy" = ${actor}, "reviewedAt" = ${now}, reason = ${message}, "updatedAt" = ${now}
    WHERE id = ${order.id} AND "receiptId" = ${receiptId} AND status IN ('review', 'exception')
      AND ("bankRef" IS NULL OR "bankRef" = ${input.ref})
    RETURNING id`;
  if (row.length !== 1) throw new Rollback("Pesanan telah berubah. Muat semula.");
  await audit(tx, order.id, receiptId, actor, "approval_exception", message);
  return { error: message };
}

export async function decideReceipt(
  _prev: ReceiptActionState,
  formData: FormData,
): Promise<ReceiptActionState> {
  if (!(await requireOwner())) return { error: "Sesi pemilik diperlukan. Sila log masuk semula." };

  const token = String(formData.get("token") ?? "");
  const decision = String(formData.get("decision") ?? "");
  const note = String(formData.get("note") ?? "").trim().slice(0, 300);
  const ref = normalizeBankRef(formData.get("paymentReference"));
  const verified = formData.get("verified") === "on";
  const verifiedSen = parseRinggitSen(formData.get("verifiedAmount"));
  if (!RECEIPT_TOKEN_RE.test(token)) return { error: "Pautan resit tidak sah." };
  if (decision !== "approved" && decision !== "rejected") return { error: "Keputusan tidak sah." };
  if (decision === "rejected" && !note) return { error: "Nyatakan sebab penolakan." };
  if (decision === "approved") {
    if (!verified) return { error: "Sahkan transaksi telah diterima dalam akaun penerima, bukan sekadar screenshot." };
    if (!validBankRef(ref)) return { error: "Masukkan nombor rujukan transaksi yang sah (6-80 aksara, ada digit)." };
    if (verifiedSen == null || verifiedSen <= 0) return { error: "Masukkan jumlah diterima yang tepat dalam RM." };
  }

  const actor = "owner";
  try {
    await ensureCsTables();
    const result = await prisma.$transaction(async (tx) => {
      await lockCS(tx);
      const receipt = await tx.receipt.findUnique({ where: { token } });
      if (!receipt) return { error: "Resit tidak dijumpai." };
      if (receipt.status !== "pending") return { error: "Resit ini sudah disemak." };
      const orders = await tx.$queryRaw<OrderRow[]>`
        SELECT * FROM "CSOrder" WHERE "receiptId" = ${receipt.id} LIMIT 1 FOR UPDATE`;
      const order = orders[0] ?? null;
      const now = new Date();

      if (decision === "rejected") {
        if (order) {
          if (order.status !== "review" && order.status !== "exception") {
            return { error: "Pesanan ini tidak boleh ditolak pada peringkat ini." };
          }
          const changed = await tx.$queryRaw<{ id: string }[]>`
            UPDATE "CSOrder" SET status = 'rejected', reason = ${note}, "reviewedBy" = ${actor},
              "reviewedAt" = ${now}, "deliveryStatus" = 'pending', "deliveryMessageId" = NULL,
              "deliveredAt" = NULL, "deliveryUpdatedAt" = ${now}, "deliveryError" = '', "updatedAt" = ${now}
            WHERE id = ${order.id} AND "receiptId" = ${receipt.id} AND status IN ('review', 'exception')
            RETURNING id`;
          if (changed.length !== 1) throw new Rollback("Pesanan telah berubah. Muat semula.");
          await audit(tx, order.id, receipt.id, actor, "rejected", note);
        } else {
          await audit(tx, null, receipt.id, actor, "rejected_unlinked", note);
        }
        const closed = await tx.receipt.updateMany({
          where: { id: receipt.id, status: "pending" },
          data: { status: "rejected", note, reviewedAt: now },
        });
        if (closed.count !== 1) throw new Rollback("Resit telah disemak.");
        revalidatePath(`/resit/${token}`);
        return {};
      }

      if (!order) return { error: "Pesanan tak dijumpai. Resit ditahan untuk semakan manual." };
      if (verifiedSen !== order.sen) {
        return { error: `Jumlah diterima tidak sama dengan pesanan (${formatRinggit(order.sen)}).` };
      }
      const messageSen = parseRinggitSen(receipt.amount);
      if (receipt.amount.trim() && messageSen != null && messageSen !== order.sen) {
        return { error: `Jumlah dalam mesej (${formatRinggit(messageSen)}) tidak sepadan dengan pesanan (${formatRinggit(order.sen)}).` };
      }
      const outcome = await approveInTx(tx, receipt.id, order, receipt, { sen: order.sen, ref }, now, actor);
      if (!outcome.error) {
        revalidatePath(`/resit/${token}`);
        revalidatePath("/rentals");
      }
      return outcome;
    });
    return result;
  } catch (error) {
    if (error instanceof Rollback) return { error: error.message };
    console.error("receipt decision failed", error);
    return { error: "Pangkalan data tidak dapat dicapai atau rekod bercanggah. Cuba lagi." };
  }
}

export async function confirmDelivery(
  _prev: ReceiptActionState,
  formData: FormData,
): Promise<ReceiptActionState> {
  if (!(await requireOwner())) return { error: "Sesi pemilik diperlukan. Sila log masuk semula." };
  const token = String(formData.get("token") ?? "");
  if (!RECEIPT_TOKEN_RE.test(token)) return { error: "Pautan resit tidak sah." };
  if (formData.get("confirmed") !== "on") return { error: "Sahkan anda telah menyemak telefon/chat penerima." };

  try {
    await ensureCsTables();
    const result = await prisma.$transaction(async (tx) => {
      await lockCS(tx);
      const receipt = await tx.receipt.findUnique({ where: { token } });
      if (!receipt) return { error: "Resit tidak dijumpai." };
      const orders = await tx.$queryRaw<OrderRow[]>`
        SELECT * FROM "CSOrder" WHERE "receiptId" = ${receipt.id} LIMIT 1 FOR UPDATE`;
      const order = orders[0];
      if (!order || order.status !== "approved") return { error: "Pesanan belum diluluskan." };
      if (order.deliveryStatus === "delivered") return { error: "Serahan sudah disahkan." };
      if (order.deliveryStatus === "none") return { error: "Tiada serahan untuk disahkan." };
      const duration = planFor(order.sen);
      if (!duration) return { error: "Pelan pesanan tidak sah." };
      const issued = await issuedAccountForOrder(tx, order.id);
      const now = new Date();
      let newEnd = asOf(order.newEnd);

      if (order.test) {
        if (order.rentalId == null) return { error: "Sewaan ujian tiada." };
        const pre = await tx.$queryRaw<TestRental[]>`SELECT * FROM "CSTestRental" WHERE id = ${order.rentalId}`;
        const rental = pre[0];
        if (!rental || rental.status !== "active") return { error: "Sewaan ujian tidak aktif. Selesaikan secara manual." };
        await tx.$queryRaw`SELECT id FROM "CSTestProduct" WHERE id = ${rental.productId} FOR UPDATE`;
        const locked = await tx.$queryRaw<TestRental[]>`SELECT * FROM "CSTestRental" WHERE id = ${rental.id} FOR UPDATE`;
        const current = locked[0];
        if (!current || current.status !== "active" || current.endAt.getTime() <= now.getTime()) {
          return { error: "Sewaan ujian tamat. Selesaikan secara manual." };
        }
        const product = (await tx.$queryRaw<TestProduct[]>`SELECT * FROM "CSTestProduct" WHERE id = ${rental.productId}`)[0];
        if (!product || !product.enabled) return { error: "Akaun ujian tidak tersedia." };
        if (!issued || !accountFingerprintMatches(issued, { password: product.accountPassword, email: product.accountEmail })) {
          return { error: "Kredensial akaun ujian telah berubah. Selesaikan secara manual." };
        }
        newEnd = order.extend
          ? extensionShift(asOf(order.newEnd) ?? current.endAt, asOf(order.reviewedAt) ?? now, now)
          : rentalEndAt(now, duration);
        if (!order.extend && current.endAt.getTime() !== (asOf(order.newEnd) ?? current.endAt).getTime()) {
          return { error: "Tempoh telah berubah. Selesaikan secara manual." };
        }
        if (product.accountExpiryDate && product.accountExpiryDate.getTime() < newEnd.getTime()) {
          return { error: "Akaun ujian tamat tempoh. Selesaikan secara manual." };
        }
        const clash = await tx.$queryRaw<{ id: number }[]>`
          SELECT id FROM "CSTestRental" WHERE "productId" = ${product.id} AND id <> ${current.id}
            AND status = 'active' AND "startAt" < ${newEnd} AND "endAt" > ${now} LIMIT 1`;
        if (clash.length) return { error: "Tempoh baharu bertindih. Selesaikan secara manual." };
        await tx.$executeRaw`UPDATE "CSTestRental" SET "endAt" = ${newEnd}, "startAt" = ${order.extend ? current.startAt : now}
          WHERE id = ${current.id}`;
      } else {
        if (order.rentalId == null) return { error: "Sewaan tiada." };
        const pre = await tx.rental.findUnique({ where: { id: order.rentalId } });
        if (!pre) return { error: "Sewaan tiada." };
        const product = await lockLiveProduct(tx, pre.productId);
        const locked = await tx.$queryRaw<{ id: number }[]>`SELECT id FROM "Rental" WHERE id = ${pre.id} FOR UPDATE`;
        const rental = locked.length ? await tx.rental.findUnique({ where: { id: pre.id } }) : null;
        if (!product || !rental || rental.status !== "active" || rental.productId !== product.id ||
            rental.customerPhone !== order.customerPhone || rental.endAt.getTime() <= now.getTime()) {
          return { error: "Sewaan tidak aktif atau akaun berubah. Selesaikan secara manual." };
        }
        const owner = await tx.user.findUnique({ where: { username: "owner" }, select: { id: true } });
        if (!owner || product.userId !== owner.id || !product.isRentable || product.quantity < 1 ||
            !product.accountEmail.trim() || !product.accountPassword.trim()) {
          return { error: "Akaun tidak lagi layak. Selesaikan secara manual." };
        }
        if (!issued || !accountFingerprintMatches(issued, { password: product.accountPassword, email: product.accountEmail })) {
          return { error: "Password atau email akaun telah berubah. Jangan sahkan serahan lama; selesaikan secara manual." };
        }
        if (!order.extend) {
          newEnd = rentalEndAt(now, duration);
        } else {
          if (!issued || !accountFingerprintMatches(issued, { password: product.accountPassword, email: product.accountEmail })) {
            return { error: "Password atau email akaun telah berubah. Selesaikan secara manual." };
          }
          const expected = asOf(order.newEnd);
          if (!expected || rental.endAt.getTime() !== expected.getTime()) {
            return { error: "Tempoh sambungan telah berubah. Muat semula." };
          }
          newEnd = extensionShift(expected, asOf(order.reviewedAt) ?? now, now);
        }
        if (product.accountExpiryDate && product.accountExpiryDate.getTime() < newEnd.getTime()) {
          return { error: "Akaun tamat tempoh sebelum serahan. Selesaikan secara manual." };
        }
        if (await rentalConflict(tx, product.id, order.extend ? rental.startAt : now, newEnd, rental.id, now)) {
          return { error: "Tempoh baharu bertindih dengan sewaan lain. Selesaikan secara manual." };
        }
        const changed = await tx.rental.updateMany({
          where: { id: rental.id, status: "active", productId: product.id, endAt: rental.endAt },
          data: order.extend ? { endAt: newEnd } : { startAt: now, endAt: newEnd },
        });
        if (changed.count !== 1) throw new Rollback("Sewaan telah berubah. Muat semula.");
      }

      const verified = await tx.$queryRaw<{ id: string }[]>`
        UPDATE "CSOrder" SET "deliveryStatus" = 'delivered', "deliveredAt" = ${now},
          "deliveryUpdatedAt" = ${now}, "deliveryError" = '', "newEnd" = ${newEnd}, "updatedAt" = ${now}
        WHERE id = ${order.id} AND "receiptId" = ${receipt.id} AND status = 'approved'
          AND "deliveryStatus" IN ('pending', 'sending', 'bridge_accepted', 'uncertain', 'failed')
        RETURNING id`;
      if (verified.length !== 1) throw new Rollback("Status serahan telah berubah. Muat semula.");
      await audit(tx, order.id, receipt.id, "owner", "delivery_confirmed", order.deliveryStatus);
      revalidatePath(`/resit/${token}`);
      revalidatePath("/rentals");
      return {};
    });
    return result;
  } catch (error) {
    if (error instanceof Rollback) return { error: error.message };
    console.error("delivery confirmation failed", error);
    return { error: "Pangkalan data tidak dapat dicapai. Cuba lagi." };
  }
}

export async function setReminder(
  _prev: ReceiptActionState,
  formData: FormData,
): Promise<ReceiptActionState> {
  if (!(await requireOwner())) return { error: "Sesi pemilik diperlukan. Sila log masuk semula." };
  const token = String(formData.get("token") ?? "");
  if (!RECEIPT_TOKEN_RE.test(token)) return { error: "Pautan resit tidak sah." };
  const remind = formData.get("remind") === "on";
  try {
    await ensureCsTables();
    const result = await prisma.$transaction(async (tx) => {
      await lockCS(tx);
      const receipt = await tx.receipt.findUnique({ where: { token } });
      if (!receipt) return { error: "Resit tidak dijumpai." };
      const orders = await tx.$queryRaw<OrderRow[]>`
        SELECT * FROM "CSOrder" WHERE "receiptId" = ${receipt.id} LIMIT 1 FOR UPDATE`;
      const order = orders[0];
      if (!order || order.status !== "approved" || order.deliveryStatus !== "delivered") {
        return { error: "Peringatan hanya boleh ditetapkan selepas serahan disahkan." };
      }
      if (!order.chatId.trim()) return { error: "Chat pelanggan tiada." };
      const now = new Date();
      await tx.$executeRaw`
        INSERT INTO "CSChat" (test, "chatId", "customerPhone", lang, paused, requested, remind, "updatedAt")
        VALUES (${order.test}, ${order.chatId}, ${order.customerPhone}, 'ms', false, false, ${remind}, ${now})
        ON CONFLICT (test, "chatId") DO UPDATE SET remind = ${remind}, "updatedAt" = ${now}`;
      await audit(tx, order.id, receipt.id, "owner", remind ? "reminder_on" : "reminder_off", "");
      revalidatePath(`/resit/${token}`);
      return {};
    });
    return result;
  } catch (error) {
    console.error("reminder setting failed", error);
    return { error: "Pangkalan data tidak dapat dicapai. Cuba lagi." };
  }
}
