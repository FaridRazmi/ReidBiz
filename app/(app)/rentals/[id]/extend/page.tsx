import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { getSessionUser } from "@/lib/auth";
import { toNumber } from "@/lib/format";
import { formatShopDateTime } from "@/lib/time";
import { DURATION_LABELS, extensionBase, isDurationType, rentalPrices } from "@/lib/rental";
import ExtendRentForm from "@/components/ExtendRentForm";

export const metadata = { title: "Extend Rental | ReidBiz" };
export const dynamic = "force-dynamic";

export default async function ExtendRentalPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const user = await getSessionUser();
  const { id } = await params;

  const rental = await prisma.rental.findFirst({
    where: { id: Number(id), userId: user.id },
    include: { product: true },
  });
  if (!rental || rental.status === "cancelled") notFound();

  const now = new Date();
  const running = rental.endAt.getTime() > now.getTime();
  const baseEndAt = extensionBase(rental.endAt, now);

  return (
    <div className="py-2" style={{ maxWidth: 640, margin: "0 auto" }}>
      <div className="mb-3">
        <Link
          href="/rentals"
          className="text-decoration-none text-muted small d-inline-flex align-items-center gap-1"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <line x1="19" y1="12" x2="5" y2="12" />
            <polyline points="12 19 5 12 12 5" />
          </svg>
          Back to Rentals
        </Link>
      </div>

      <div className="sb-card">
        <div className="sb-card-header">
          <div>
            <h1 className="h5 mb-0">Extend: {rental.product.name}</h1>
            <span className="text-muted small">
              {rental.customerName} ·{" "}
              {isDurationType(rental.durationType)
                ? DURATION_LABELS[rental.durationType]
                : rental.durationType}{" "}
              booked, ends {formatShopDateTime(rental.endAt)}
            </span>
          </div>
          {running ? (
            <span className="sb-badge sb-badge-in-stock">Running</span>
          ) : (
            <span className="sb-badge sb-badge-out-of-stock">Ended</span>
          )}
        </div>

        <div className="sb-card-body p-4">
          {!running && (
            <div className="sb-alert sb-alert-warning mb-4">
              <span>
                This rental already ended. Added time counts from now, so the customer still gets
                the full amount you add.
              </span>
            </div>
          )}

          <ExtendRentForm
            rentalId={rental.id}
            productName={rental.product.name}
            customerName={rental.customerName}
            baseEndAt={baseEndAt.toISOString()}
            currentPrice={toNumber(rental.price)}
            prices={rentalPrices(rental.product)}
            accountExpiry={rental.product.accountExpiryDate?.toISOString() ?? null}
          />
        </div>
      </div>
    </div>
  );
}
