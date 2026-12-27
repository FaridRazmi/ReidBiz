import { prisma } from "@/lib/prisma";
import { issuedAccounts } from "@/lib/rotation";
import { ensureCsTables, heldProductIds, type CsDb } from "@/lib/cs";
import { accountExpiryStatus, priceForProduct, rentalEndAt, type DurationType } from "@/lib/rental";
import { CS_MONTH_MIN_SEN, labels, planFor } from "@/lib/cs-core";

export { labels, planFor };

export type MatchOrder = { id: string; test?: boolean; productId?: number; rentalId?: number | null };

export async function activeRental(phone: string, id?: number, db: CsDb = prisma) {
  const rows = await db.rental.findMany({
    where: { id, customerPhone: phone, status: "active", startAt: { lte: new Date() }, endAt: { gt: new Date() },
      user: { username: "owner" }, product: { isRentable: true, quantity: { gt: 0 } } },
    include: { product: true }, take: 2,
  });
  return rows.length === 1 ? rows[0] : null;
}

export async function matchReceipt(
  receipt: { id?: number; quotedSen: number; amount: string; rentalId?: number | null; customerPhone?: string },
  db: CsDb = prisma,
  order: MatchOrder | null = null,
) {
  await ensureCsTables();
  if (order?.test) return { error: "Pesanan ujian tidak boleh guna stok langsung." } as const;
  if (receipt.id) {
    const linked = await db.$queryRaw<{ id: string; test: boolean }[]>`
      SELECT id, test FROM "CSOrder" WHERE "receiptId" = ${receipt.id} LIMIT 1`;
    if (linked[0]) {
      if (linked[0].test) return { error: "Resit ujian mesti diluluskan melalui aliran CS, bukan lulusan lama." } as const;
      if (!order || order.id !== linked[0].id) {
        return { error: "Resit ini terikat pada pesanan CS. Guna aliran kelulusan CS, bukan lulusan lama." } as const;
      }
    }
  }
  const { quotedSen, amount } = receipt;
  const durationType = planFor(quotedSen);
  if (!durationType) return { error: "Pelan belum disahkan. Minta pelanggan sahkan pelan dan hantar semula resit." } as const;
  if (amount && (!/^RM\s*\d+(?:[.,]\d{1,2})?$/i.test(amount) ||
      Math.round(Number(amount.slice(2).replace(",", ".")) * 100) !== quotedSen)) {
    return { error: "Jumlah dalam mesej tak sepadan dengan pelan. Semak dengan pelanggan." } as const;
  }
  const now = new Date();
  const held = await heldProductIds(db, now, order?.id ?? "");
  if (quotedSen >= CS_MONTH_MIN_SEN && order?.productId) {
    const pinned = await db.product.findFirst({ where: { id: order.productId, user: { username: "owner" }, isRentable: true } });
    if (pinned && Math.round(priceForProduct(pinned, "month") * 100) !== quotedSen) {
      return { error: "Harga pelan tidak sepadan dengan akaun yang ditahan." } as const;
    }
  }
  if (receipt.rentalId != null) {
    const rental = await activeRental(receipt.customerPhone || "", receipt.rentalId, db);
    if (!rental) return { error: "Sewaan aktif tak dapat dipadankan. Semak dengan admin." } as const;
    const product = rental.product;
    if (order?.productId && product.id !== order.productId) {
      return { error: "Tempoh sambungan tak tersedia. Semak dengan admin." } as const;
    }
    const endAt = rentalEndAt(rental.endAt, durationType);
    if (accountExpiryStatus(product.accountExpiryDate, endAt) === "expired" ||
        (durationType === "month" && Math.round(priceForProduct(product, durationType)*100) !== quotedSen) ||
        held.has(product.id) ||
        await db.rental.count({ where: { productId: product.id, id: { not: rental.id }, status: "active", startAt: { lt: endAt }, endAt: { gt: now } } }))
      return { error: "Tempoh sambungan tak tersedia. Semak dengan admin." } as const;
    return { product, rental, durationType, now, endAt, price: quotedSen / 100 } as const;
  }
  const endAt = rentalEndAt(now, durationType);
  const [products, issued, active] = await Promise.all([
    db.product.findMany({ where: { isRentable: true, quantity: { gt: 0 }, user: { username: "owner" },
      ...(order?.productId ? { id: order.productId } : {}) }, orderBy: { id: "asc" } }),
    issuedAccounts(db),
    db.rental.findMany({ where: { status: "active", endAt: { gt: now } }, select: { productId: true } }),
  ]);
  const busy = new Set(active.map(r => r.productId));
  const product = products.find(p => !busy.has(p.id) && !issued.has(p.id) && !held.has(p.id) && p.accountEmail.trim() && p.accountPassword.trim() &&
    accountExpiryStatus(p.accountExpiryDate, endAt) !== "expired" &&
    (durationType !== "month" || Math.round(priceForProduct(p, durationType) * 100) === quotedSen));
  if (!product) return { error: "Tiada akaun tersedia untuk pelan ini. Semak stok dan muat semula." } as const;
  return { product, durationType, now, endAt, price: quotedSen / 100 } as const;
}
