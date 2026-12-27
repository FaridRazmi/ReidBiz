"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { issuedAccounts } from "@/lib/rotation";
import { prisma } from "@/lib/prisma";
import { getSessionUser } from "@/lib/auth";
import {
  accountExpiryStatus,
  durationHours,
  extensionBase,
  isDurationType,
  priceForProduct,
  rentalEndAt,
} from "@/lib/rental";
import { formatShopDateTimeFull } from "@/lib/time";

export type RentState = { error?: string };
export type ExtendState = { error?: string };

function revalidateAll() {
  revalidatePath("/rentals");
  revalidatePath("/products");
  revalidatePath("/dashboard");
  revalidatePath("/reports/profit");
}

export async function createRental(
  _prev: RentState,
  formData: FormData,
): Promise<RentState> {
  const user = await getSessionUser();

  const id = Number(formData.get("id"));
  const product = await prisma.product.findFirst({ where: { id, userId: user.id } });
  if (!product || !product.isRentable) redirect("/products");

  const durationType = String(formData.get("duration_type") ?? "");
  if (!isDurationType(durationType)) {
    return { error: "Choose a valid rental duration." };
  }

  const customerName = String(formData.get("customer_name") ?? "").trim();
  if (!customerName) {
    return { error: "Customer name is required." };
  }
  const customerPhone = String(formData.get("customer_phone") ?? "").trim();

  const startRaw = String(formData.get("start_at") ?? "").trim();
  // datetime-local sends wall-clock time with no timezone; the shop runs on
  // MYT (UTC+8), so tag it with the offset before the server (UTC) parses it.
  const parsedStart = startRaw ? new Date(`${startRaw}:00+08:00`) : new Date();
  const startAt = Number.isNaN(parsedStart.getTime()) ? new Date() : parsedStart;
  const endAt = rentalEndAt(startAt, durationType);

  if (endAt.getTime() <= Date.now()) {
    return {
      error: "That rental would already be over. Check the start date and the duration.",
    };
  }

  const expiryAtEnd = accountExpiryStatus(product.accountExpiryDate, endAt);
  if (expiryAtEnd === "expired") {
    return {
      error:
        "The account expires before this rental ends. Pick a shorter duration or update the expiry date.",
    };
  }

  const slots = product.quantity;
  if (slots <= 0) {
    return {
      error: "This item has 0 slots. Set Units in Stock to the number of accounts you can rent out.",
    };
  }

  const conflicts = await prisma.rental.count({
    where: {
      productId: product.id,
      status: { in: ["active", "completed"] },
      startAt: { lt: endAt },
      endAt: { gt: startAt },
    },
  });

  if (conflicts >= slots) {
    return {
      error: "All slots are taken for this period. Pick a different time.",
    };
  }

  const tierPrice = priceForProduct(product, durationType);
  if (tierPrice <= 0) {
    return {
      error: "This duration has no price set. Update the item pricing before renting it out.",
    };
  }

  const priceRaw = String(formData.get("price") ?? "").trim();
  const parsedPrice = priceRaw ? Number(priceRaw) : tierPrice;
  const price =
    Number.isFinite(parsedPrice) && parsedPrice >= 0 ? Math.round(parsedPrice * 100) / 100 : tierPrice;
  const promoNote = String(formData.get("promo_note") ?? "").trim();
  const isPromo = price < tierPrice;

  const created = await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "Product" WHERE id = ${product.id} FOR UPDATE`;
    if ((await issuedAccounts(tx)).has(product.id)) return false;
    await tx.rental.create({
    data: {
      userId: user.id,
      productId: product.id,
      customerName,
      customerPhone,
      durationType,
      startAt,
      endAt,
      price,
      originalPrice: tierPrice,
      isPromo,
      promoNote,
      status: "active",
    },
    });
    return true;
  });
  if (!created) return { error: "Password telah digunakan. Semak sewaan dan tukar password di Produk." };
  revalidateAll();
  redirect("/rentals");
}

export async function extendRental(
  _prev: ExtendState,
  formData: FormData,
): Promise<ExtendState> {
  const user = await getSessionUser();

  const id = Number(formData.get("id"));
  const rental = await prisma.rental.findFirst({
    where: { id, userId: user.id },
    include: { product: true },
  });
  if (!rental) return { error: "That rental record no longer exists." };
  if (rental.status === "cancelled") {
    return { error: "A cancelled rental cannot be extended." };
  }

  if (rental.endAt <= new Date() && await prisma.receipt.count({ where: { rentalId: id, status: "approved" } })) {
    return { error: "Sewa sudah tamat. Tukar password sebelum sewaan baru." };
  }
  const mode = String(formData.get("extend_type") ?? "");
  let hours = 0;
  if (mode === "custom") {
    hours = Number(formData.get("custom_hours"));
  } else if (isDurationType(mode)) {
    hours = durationHours(mode);
  }
  if (!Number.isFinite(hours) || hours <= 0) {
    return { error: "Choose how much time to add." };
  }
  if (hours > 24 * 365) {
    return { error: "That is more than a year of extra time. Pick a shorter extension." };
  }

  const now = new Date();
  const baseEndAt = extensionBase(rental.endAt, now);
  const endAt = new Date(baseEndAt.getTime() + hours * 60 * 60 * 1000);

  const priceRaw = String(formData.get("price") ?? "").trim();
  const parsedPrice = Number(priceRaw);
  if (!priceRaw || !Number.isFinite(parsedPrice) || parsedPrice < 0) {
    return { error: "Enter the price charged for the added time." };
  }
  const price = Math.round(parsedPrice * 100) / 100;

  const expiry = rental.product.accountExpiryDate;
  if (expiry && accountExpiryStatus(expiry, endAt) === "expired") {
    return {
      error: `The account expires ${formatShopDateTimeFull(expiry)}, before the new end date. Update the account expiry first.`,
    };
  }

  const slots = Math.max(rental.product.quantity, 0);
  if (slots <= 0) {
    return { error: "This item has 0 slots. Set Units in Stock to the number of accounts you can rent out." };
  }

  const conflicts = await prisma.rental.count({
    where: {
      productId: rental.productId,
      id: { not: rental.id },
      status: { in: ["active", "completed"] },
      startAt: { lt: endAt },
      endAt: { gt: baseEndAt },
    },
  });

  if (conflicts >= slots) {
    return {
      error: "Another booking holds this slot during the added time. End or move that booking first.",
    };
  }

  await prisma.rental.update({
    where: { id: rental.id },
    data: {
      endAt,
      price: Number(rental.price) + price,
      status: "active",
    },
  });

  revalidateAll();
  redirect("/rentals?ok=extended");
}

export async function endRental(formData: FormData) {
  const user = await getSessionUser();

  const id = Number(formData.get("id"));
  const rental = await prisma.rental.findFirst({ where: { id, userId: user.id } });
  if (!rental) redirect("/rentals?error=missing");

  if (rental.status !== "active" || rental.endAt.getTime() <= Date.now()) {
    if (rental.status === "active") {
      await prisma.rental.update({ where: { id }, data: { status: "completed" } });
      revalidateAll();
    }
    redirect("/rentals");
  }

  const endedAt = new Date();
  await prisma.rental.update({
    where: { id },
    data: {
      status: "completed",
      endAt: endedAt < rental.endAt ? endedAt : rental.endAt,
    },
  });

  revalidateAll();
  redirect("/rentals");
}

export async function deleteRental(formData: FormData) {
  const user = await getSessionUser();

  const id = Number(formData.get("id"));
  const rental = await prisma.rental.findFirst({ where: { id, userId: user.id } });
  if (!rental) redirect("/rentals?error=missing");

  if (rental.status === "active" && rental.endAt.getTime() > Date.now()) {
    redirect("/rentals?error=active");
  }

  await prisma.rental.delete({ where: { id } });

  revalidateAll();
  redirect("/rentals");
}
