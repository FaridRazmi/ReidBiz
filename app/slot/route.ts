import { issuedAccounts } from "@/lib/rotation";
import { prisma } from "@/lib/prisma";
import { toNumber } from "@/lib/format";

export const dynamic = "force-dynamic";

function stamp(date: Date) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: process.env.SHOP_TIMEZONE || "Asia/Kuala_Lumpur",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  const hour = get("hour") === "24" ? "00" : get("hour");
  return `${get("day")}/${get("month")}/${get("year")} ${hour}:${get("minute")} MYT`;
}

function plain(body: string, status = 200) {
  return new Response(body + "\n", {
    status,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

export async function GET() {
  try {
    const owner = await prisma.user.findUnique({
      where: { username: "owner" },
      select: { id: true },
    });
    if (!owner) return plain("Status slot: tiada slot disenaraikan sekarang.");

    const issued = await issuedAccounts();
    const now = new Date();
    const [products, activeRentals] = await Promise.all([
      prisma.product.findMany({
        where: { userId: owner.id, isRentable: true },
        orderBy: { id: "asc" },
        select: { id: true, quantity: true, rentalPriceMonth: true },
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

    const slots = products.map((product) => ({
      available: !issued.has(product.id) && product.quantity > 0 && !(activeByProduct.get(product.id) ?? 0),
      month: product.rentalPriceMonth ? toNumber(product.rentalPriceMonth) : 0,
    }));
    const free = slots.filter((slot) => slot.available).length;

    const lines = [
      `Status slot (${stamp(now)})`,
      `Kosong: ${free} / ${slots.length}`,
      ...slots.map(
        (slot, index) =>
          `Akaun ${index + 1}: ${slot.available ? "Kosong" : "Disewa"}${
            slot.month > 0 ? ` (RM${slot.month}/bulan)` : ""
          }`,
      ),
    ];
    return plain(lines.join("\n"));
  } catch {
    return plain("Status slot tidak dapat disemak sekarang.");
  }
}
