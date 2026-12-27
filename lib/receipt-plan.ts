import { prisma } from "@/lib/prisma";
import { issuedAccounts } from "@/lib/rotation";
import { accountExpiryStatus, priceForProduct, rentalEndAt, type DurationType } from "@/lib/rental";

export function planFor(sen: number): DurationType | null {
  if (sen === 150) return "3h";
  if (sen === 350) return "day";
  if (sen === 1900) return "week";
  return sen >= 7500 ? "month" : null;
}

export const labels = { "3h": "3 jam", day: "1 hari", week: "1 minggu", month: "1 bulan" };

export async function activeRental(phone: string, id?: number) {
  const rows = await prisma.rental.findMany({
    where: { id, customerPhone: phone, status: "active", startAt: { lte: new Date() }, endAt: { gt: new Date() },
      user: { username: "owner" }, product: { isRentable: true, quantity: { gt: 0 } } },
    include: { product: true }, take: 2,
  });
  return rows.length === 1 ? rows[0] : null;
}

export async function matchReceipt(receipt: { quotedSen: number; amount: string; rentalId?: number | null; customerPhone?: string }) {
  const { quotedSen, amount } = receipt;
  const durationType = planFor(quotedSen);
  if (!durationType) return { error: "Pelan belum disahkan. Minta pelanggan sahkan pelan dan hantar semula resit." } as const;
  if (amount && (!/^RM\s*\d+(?:[.,]\d{1,2})?$/i.test(amount) ||
      Math.round(Number(amount.slice(2).replace(",", ".")) * 100) !== quotedSen)) {
    return { error: "Jumlah dalam mesej tak sepadan dengan pelan. Semak dengan pelanggan." } as const;
  }
  const now = new Date();
  if (receipt.rentalId != null) {
    const rental = await activeRental(receipt.customerPhone || "", receipt.rentalId);
    if (!rental) return { error: "Sewaan aktif tak dapat dipadankan. Semak dengan admin." } as const;
    const product = rental.product;
    const endAt = rentalEndAt(rental.endAt, durationType);
    if (accountExpiryStatus(product.accountExpiryDate, endAt) === "expired" ||
        (durationType === "month" && Math.round(priceForProduct(product, durationType)*100) !== quotedSen) ||
        await prisma.rental.count({ where: { productId: product.id, id: { not: rental.id }, status: "active", startAt: { lt: endAt }, endAt: { gt: now } } }))
      return { error: "Tempoh sambungan tak tersedia. Semak dengan admin." } as const;
    return { product, rental, durationType, now, endAt, price: quotedSen / 100 } as const;
  }
  const endAt = rentalEndAt(now, durationType);
  const [products, issued, active] = await Promise.all([
    prisma.product.findMany({ where: { isRentable: true, quantity: { gt: 0 }, user: { username: "owner" } }, orderBy: { id: "asc" } }),
    issuedAccounts(),
    prisma.rental.findMany({ where: { status: "active", endAt: { gt: now } }, select: { productId: true } }),
  ]);
  const busy = new Set(active.map(r => r.productId));
  const product = products.find(p => !busy.has(p.id) && !issued.has(p.id) && p.accountEmail.trim() && p.accountPassword.trim() &&
    accountExpiryStatus(p.accountExpiryDate, endAt) !== "expired" &&
    (durationType !== "month" || Math.round(priceForProduct(p, durationType) * 100) === quotedSen));
  if (!product) return { error: "Tiada akaun tersedia untuk pelan ini. Semak stok dan muat semula." } as const;
  return { product, durationType, now, endAt, price: quotedSen / 100 } as const;
}