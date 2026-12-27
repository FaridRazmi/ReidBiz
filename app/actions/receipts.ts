"use server";

import { revalidatePath } from "next/cache";
import { issuedAccounts } from "@/lib/rotation";
import { prisma } from "@/lib/prisma";
import { RECEIPT_TOKEN_RE, ensureReceiptTable } from "@/lib/receipts";
import {
  accountExpiryStatus,

  priceForProduct,
} from "@/lib/rental";
import { matchReceipt } from "@/lib/receipt-plan";

export type ReceiptActionState = { error?: string };

export async function decideReceipt(
  _prev: ReceiptActionState,
  formData: FormData,
): Promise<ReceiptActionState> {
  const token = String(formData.get("token") ?? "");
  const decision = String(formData.get("decision") ?? "");
  const note = String(formData.get("note") ?? "").trim().slice(0, 300);

  if (!RECEIPT_TOKEN_RE.test(token)) return { error: "Pautan resit tidak sah." };
  if (decision !== "approved" && decision !== "rejected") return { error: "Keputusan tidak sah." };

  try {
    await ensureReceiptTable();
    const receipt = await prisma.receipt.findUnique({
      where: { token },
      select: { id: true, status: true, rentalId: true, customerName: true, customerPhone: true, amount: true, quotedSen: true },
    });
    if (!receipt) return { error: "Resit tidak dijumpai." };
    if (receipt.status !== "pending") return { error: "Resit ini sudah disemak." };

    const base = { status: decision, note, reviewedAt: new Date() };
    if (decision === "rejected") {
      await prisma.receipt.updateMany({
        where: { id: receipt.id, status: "pending" },
        data: base,
      });
      revalidatePath(`/resit/${token}`);
      return {};
    }

    const match = await matchReceipt(receipt);
    if (!match.product) return { error: match.error };
    const { product, durationType, now, endAt, price } = match;
    const email = product.accountEmail.trim();
    const password = product.accountPassword.trim();
    const tierPrice = priceForProduct(product, durationType);

    const saved = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Product" WHERE id = ${product.id} FOR UPDATE`;
      const current = await tx.product.findUnique({ where: { id: product.id } });
      if (match.rental) {
        const old = match.rental;
        if (!current?.isRentable || current.quantity < 1 || current.userId !== old.userId ||
            current.accountEmail !== product.accountEmail || current.accountPassword !== product.accountPassword ||
            accountExpiryStatus(current.accountExpiryDate, endAt) === "expired" || priceForProduct(current, durationType) !== tierPrice ||
            await tx.rental.count({where:{productId:product.id,id:{not:old.id},status:"active",startAt:{lt:endAt},endAt:{gt:new Date()}}})) return 0;
        const changed = await tx.rental.updateMany({where:{id:old.id,customerPhone:receipt.customerPhone,productId:product.id,
          status:"active",endAt:{equals:old.endAt,gt:new Date()}},data:{endAt,price:{increment:price}}});
        if (!changed.count) return 0;
        const claim = await tx.receipt.updateMany({where:{id:receipt.id,status:"pending",rentalId:old.id},
          data:{...base,accountId:product.id,accountNote:`Sambungan hingga ${endAt.toLocaleString("en-GB",{timeZone:"Asia/Kuala_Lumpur",dateStyle:"short",timeStyle:"short"})} MYT`}});
        if (claim.count !== 1) throw new Error("Already reviewed");
        return 1;
      }
      if (!current?.isRentable || current.quantity < 1 || current.userId !== product.userId ||
          accountExpiryStatus(current.accountExpiryDate, endAt) === "expired" ||
          priceForProduct(current, durationType) !== tierPrice || current.accountEmail !== email ||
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
          isPromo: tierPrice > price,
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
          accountNote: current.accountNote.trim(),
          rentalId: rental.id,
        },
      });
      if (result.count !== 1) throw new Error("Receipt already reviewed");
      return result.count;
    });

    if (saved !== 1 && match.rental) return {error:"Sewaan berubah atau sudah tamat. Semak semula."};
    if (saved !== 1) return { error: "Akaun belum tersedia. Semak sewaan dan tukar password lama di Produk." };

    revalidatePath(`/resit/${token}`);
    revalidatePath("/rentals");
    return {};
  } catch {
    return { error: "Pangkalan data tidak dapat dicapai. Cuba lagi sekejap." };
  }
}