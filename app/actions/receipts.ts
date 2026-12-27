"use server";

import { revalidatePath } from "next/cache";
import { issuedAccounts } from "@/lib/rotation";
import { prisma } from "@/lib/prisma";
import { RECEIPT_TOKEN_RE, ensureReceiptTable } from "@/lib/receipts";
import {
  accountExpiryStatus,
  isDurationType,
  priceForProduct,
  rentalEndAt,
} from "@/lib/rental";

export type ReceiptActionState = { error?: string };

function parseAmount(value: string): number {
  const match = String(value ?? "").replace(",", ".").match(/\d+(?:\.\d+)?/);
  const amount = match ? Number(match[0]) : 0;
  return Number.isFinite(amount) && amount > 0 ? Math.round(amount * 100) / 100 : 0;
}

export async function decideReceipt(
  _prev: ReceiptActionState,
  formData: FormData,
): Promise<ReceiptActionState> {
  const token = String(formData.get("token") ?? "");
  const decision = String(formData.get("decision") ?? "");
  const note = String(formData.get("note") ?? "").trim().slice(0, 300);
  const accountId = Number(formData.get("account_id") ?? 0);
  const durationType = String(formData.get("duration_type") ?? "");

  if (!RECEIPT_TOKEN_RE.test(token)) return { error: "Pautan resit tidak sah." };
  if (decision !== "approved" && decision !== "rejected") return { error: "Keputusan tidak sah." };

  try {
    await ensureReceiptTable();
    const receipt = await prisma.receipt.findUnique({
      where: { token },
      select: { id: true, status: true, customerName: true, customerPhone: true, amount: true },
    });
    if (!receipt) return { error: "Resit tidak dijumpai." };
    if (receipt.status !== "pending") return { error: "Resit ini sudah disemak." };

    const base = { status: decision, note, reviewedAt: new Date() };
    const giveAccount = decision === "approved" && Number.isInteger(accountId) && accountId > 0;

    if (!giveAccount) {
      await prisma.receipt.updateMany({
        where: { id: receipt.id, status: "pending" },
        data: base,
      });
      revalidatePath(`/resit/${token}`);
      return {};
    }

    if (!isDurationType(durationType)) {
      return { error: "Pilih tempoh sewa untuk akaun yang diberi." };
    }

    const product = await prisma.product.findFirst({
      where: { id: accountId, isRentable: true, user: { username: "owner" } },
    });
    if (!product) return { error: "Akaun tidak dijumpai." };

    const email = product.accountEmail.trim();
    const password = product.accountPassword.trim();
    if (!email || !password) {
      return { error: "Isi email/ID dan password akaun di halaman produk dulu." };
    }

    const now = new Date();
    const activeRentals = await prisma.rental.count({
      where: { productId: product.id, status: "active", endAt: { gt: now } },
    });
    if (activeRentals >= Math.max(1, product.quantity)) {
      return { error: "Akaun ini masih disewa. Pilih akaun yang kosong." };
    }

    const endAt = rentalEndAt(now, durationType);
    if (accountExpiryStatus(product.accountExpiryDate, endAt) === "expired") {
      return { error: "Akaun tamat tempoh sebelum sewa habis. Semak tarikh tamat akaun." };
    }

    const tierPrice = priceForProduct(product, durationType);
    const price = tierPrice > 0 ? tierPrice : parseAmount(receipt.amount);

    const saved = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Product" WHERE id = ${product.id} FOR UPDATE`;
      const current = await tx.product.findUnique({ where: { id: product.id } });
      if (!current?.isRentable || current.quantity < 1 || current.accountEmail !== email ||
          current.accountPassword !== password || (await issuedAccounts(tx)).has(product.id) ||
          await tx.rental.count({ where: { productId: product.id, status: "active", endAt: { gt: now } } })) return 0;
      const rental = await tx.rental.create({
        data: {
          userId: product.userId,
          productId: product.id,
          customerName: receipt.customerName || "Pelanggan",
          customerPhone: receipt.customerPhone,
          durationType,
          startAt: now,
          endAt,
          price,
          originalPrice: tierPrice > 0 ? tierPrice : null,
          isPromo: false,
          status: "active",
        },
      });
      const result = await tx.receipt.updateMany({
        where: { id: receipt.id, status: "pending" },
        data: {
          ...base,
          accountId: product.id,
          accountName: product.name,
          accountEmail: email,
          accountPassword: password,
          accountNote: product.accountNote.trim(),
          rentalId: rental.id,
        },
      });
      if (result.count !== 1) throw new Error("Receipt already reviewed");
      return result.count;
    });

    if (saved !== 1) return { error: "Akaun belum tersedia. Semak sewaan dan tukar password lama di Produk." };

    revalidatePath(`/resit/${token}`);
    revalidatePath("/rentals");
    return {};
  } catch {
    return { error: "Pangkalan data tidak dapat dicapai. Cuba lagi sekejap." };
  }
}
