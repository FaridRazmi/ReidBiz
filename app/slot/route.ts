import { issuedAccounts } from "@/lib/rotation";
import { prisma } from "@/lib/prisma";
import { ensureCsTables, heldProductIds, planFor, CS_MONTH_MIN_SEN } from "@/lib/cs";
import { accountExpiryStatus, priceForProduct, rentalEndAt } from "@/lib/rental";

export const dynamic = "force-dynamic";

function plain(body: string, status = 200) {
  return new Response(body + "\n", {
    status,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

export async function GET(request: Request) {
  try {
    if (process.env.CS_SALES_OPEN === "false") {
      return plain("Tempahan online ditutup buat masa ini.");
    }
    await ensureCsTables();
    const rawSen = Number(new URL(request.url).searchParams.get("sen") ?? "");
    const requestedSen = Number.isInteger(rawSen) && rawSen > 0 ? rawSen : null;
    const durationType = requestedSen ? planFor(requestedSen) : null;
    if (requestedSen && !durationType) return plain("Pelan tidak sah.");

    const owner = await prisma.user.findUnique({
      where: { username: "owner" },
      select: { id: true },
    });
    if (!owner) return plain("Status slot: tiada slot disenaraikan sekarang.");

    const now = new Date();
    const endAt = durationType ? rentalEndAt(now, durationType) : now;
    const [issued, held, products, activeRentals] = await Promise.all([
      issuedAccounts(),
      heldProductIds(prisma, now),
      prisma.product.findMany({
        where: {
          userId: owner.id,
          isRentable: true,
          quantity: { gt: 0 },
        },
        orderBy: { id: "asc" },
        select: {
          id: true,
          accountEmail: true,
          accountPassword: true,
          accountExpiryDate: true,
          rentalPrice3h: true,
          rentalPriceDay: true,
          rentalPriceWeek: true,
          rentalPriceMonth: true,
        },
      }),
      prisma.rental.groupBy({
        by: ["productId"],
        where: { userId: owner.id, status: "active", endAt: { gt: now } },
        _count: { _all: true },
      }),
    ]);

    const activeByProduct = new Map(
      activeRentals.map((group) => [group.productId, group._count._all]),
    );

    const free = products.filter((product) => {
      if (issued.has(product.id) || held.has(product.id)) return false;
      if ((activeByProduct.get(product.id) ?? 0) > 0) return false;
      if (!product.accountEmail.trim() || !product.accountPassword.trim()) return false;
      if (accountExpiryStatus(product.accountExpiryDate, endAt) === "expired") return false;
      if (requestedSen && durationType === "month") {
        if (requestedSen < CS_MONTH_MIN_SEN) return false;
        if (Math.round(priceForProduct(product, "month") * 100) !== requestedSen) return false;
      }
      return true;
    }).length;

    return plain(free ? "Ada slot kosong." : "Slot penuh sekarang.");
  } catch {
    return plain("Status slot tidak dapat disemak sekarang.");
  }
}
