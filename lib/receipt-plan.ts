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

export async function matchReceipt(receipt: { quotedSen: number; amount: string }) {
  const { quotedSen, amount } = receipt;
  const durationType = planFor(quotedSen);
  if (!durationType) return { error: "Pelan belum disahkan. Minta pelanggan sahkan pelan dan hantar semula resit." } as const;
  if (amount && (!/^RM\s*\d+(?:[.,]\d{1,2})?$/i.test(amount) ||
      Math.round(Number(amount.slice(2).replace(",", ".")) * 100) !== quotedSen)) {
    return { error: "Jumlah dalam mesej tak sepadan dengan pelan. Semak dengan pelanggan." } as const;
  }
  const now = new Date();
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
