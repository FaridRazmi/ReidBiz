import { notFound } from "next/navigation";
import type { Receipt } from "@prisma/client";
import { issuedAccounts } from "@/lib/rotation";
import { prisma } from "@/lib/prisma";
import { formatShopDateTimeFull } from "@/lib/time";
import { RECEIPT_TOKEN_RE, ensureReceiptTable } from "@/lib/receipts";
import ReceiptDecisionForm from "@/components/ReceiptDecisionForm";

export const metadata = { title: "Semakan resit | ReidBiz" };
export const dynamic = "force-dynamic";

const STATUS_VIEW: Record<string, { label: string; badge: string }> = {
  pending: { label: "Menunggu semakan", badge: "sb-badge-low-stock" },
  approved: { label: "Diluluskan", badge: "sb-badge-in-stock" },
  rejected: { label: "Ditolak", badge: "sb-badge-out-of-stock" },
};

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main className="rc-page">
      <div className="rc-shell">
        <div className="rc-brand">
          <img src="/icons/icon-192.png" alt="" width={24} height={24} />
          <span>ReidBiz · Semakan resit</span>
        </div>
        {children}
      </div>
    </main>
  );
}

export default async function ReceiptPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!RECEIPT_TOKEN_RE.test(token)) notFound();

  let receipt: Receipt | null = null;
  try {
    await ensureReceiptTable();
    receipt = await prisma.receipt.findUnique({ where: { token } });
  } catch {
    return (
      <Shell>
        <h1 className="rc-title">Semakan resit</h1>
        <div className="sb-alert sb-alert-danger" role="alert">
          <span>Pangkalan data belum sedia. Cuba muat semula seketika lagi.</span>
        </div>
      </Shell>
    );
  }
  if (!receipt) notFound();

  const status = STATUS_VIEW[receipt.status] ?? STATUS_VIEW.pending;
  const imageSrc = receipt.imageData
    ? `/api/receipts/${receipt.id}/image?t=${receipt.token}`
    : "";
  const name = receipt.customerName || "Pelanggan";

  let accounts: { id: number; name: string; available: boolean; ready: boolean }[] = [];
  if (receipt.status === "pending") {
    try {
      const owner = await prisma.user.findUnique({
        where: { username: "owner" },
        select: { id: true },
      });
      if (owner) {
        const issued = await issuedAccounts();
    const now = new Date();
        const [products, activeGroups] = await Promise.all([
          prisma.product.findMany({
            where: { userId: owner.id, isRentable: true },
            orderBy: { id: "asc" },
            select: {
              id: true,
              name: true,
              quantity: true,
              accountEmail: true,
              accountPassword: true,
            },
          }),
          prisma.rental.groupBy({
            by: ["productId"],
            where: { userId: owner.id, status: "active", endAt: { gt: now } },
            _count: { _all: true },
          }),
        ]);
        const busy = new Map(activeGroups.map((group) => [group.productId, group._count._all]));
        accounts = products.map((product) => ({
          id: product.id,
          name: product.name,
          available: !issued.has(product.id) && product.quantity > 0 && !(busy.get(product.id) ?? 0),
          ready: Boolean(product.accountEmail.trim() && product.accountPassword.trim()),
        }));
      }
    } catch {
      accounts = [];
    }
  }

  return (
    <Shell>
      <h1 className="rc-title">Semakan resit</h1>
      <p className="rc-sub">
        {name}
        {receipt.amount ? ` · ${receipt.amount}` : ""} · {formatShopDateTimeFull(receipt.createdAt)}
      </p>

      <article className="rc-card">
        <figure className="rc-figure">
          {imageSrc ? (
            <img
              src={imageSrc}
              alt={`Resit bayaran daripada ${name}`}
              width={560}
              height={800}
            />
          ) : (
            <div className="rc-figure-empty">
              Pelanggan hantar mesej tanpa gambar resit.
            </div>
          )}
        </figure>

        <div className="rc-body">
          <div className="rc-row">
            <span className={`sb-badge ${status.badge}`}>{status.label}</span>
            {imageSrc ? (
              <a className="rc-link" href={imageSrc} target="_blank" rel="noreferrer">
                Buka saiz penuh
              </a>
            ) : null}
          </div>

          <dl className="rc-dl">
            <dt>Nama</dt>
            <dd>{name}</dd>
            <dt>Nombor</dt>
            <dd>{receipt.customerPhone ? `+${receipt.customerPhone}` : "Tidak diketahui"}</dd>
            <dt>Jumlah</dt>
            <dd>{receipt.amount || "Tidak dikesan"}</dd>
            <dt>Diterima</dt>
            <dd>{formatShopDateTimeFull(receipt.createdAt)}</dd>
          </dl>

          {receipt.message ? (
            <div>
              <p className="rc-label">Mesej pelanggan</p>
              <p className="rc-quote">{receipt.message}</p>
            </div>
          ) : null}

          {receipt.status === "approved" ? (
            <div className="rc-result rc-result-approved">
              <p className="rc-result-title">Resit diluluskan</p>
              <p className="rc-result-copy">
                {receipt.accountName
                  ? `Butiran akaun ${receipt.accountName} dihantar automatik ke WhatsApp pelanggan.`
                  : "Pelanggan akan dimaklumkan melalui WhatsApp. Hantar butiran akaun di chat pelanggan."}
              </p>
              {receipt.note ? <p className="rc-quote">Nota: {receipt.note}</p> : null}
            </div>
          ) : null}

          {receipt.status === "rejected" ? (
            <div className="rc-result rc-result-rejected">
              <p className="rc-result-title">Resit ditolak</p>
              <p className="rc-result-copy">
                Pelanggan akan dimaklumkan melalui WhatsApp. Hubungi pelanggan di chat jika perlu
                penjelasan.
              </p>
              {receipt.note ? <p className="rc-quote">Nota: {receipt.note}</p> : null}
            </div>
          ) : null}
        </div>
      </article>

      {receipt.status === "pending" ? (
        <ReceiptDecisionForm token={receipt.token} accounts={accounts} />
      ) : null}
    </Shell>
  );
}
