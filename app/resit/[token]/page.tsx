import { notFound, redirect } from "next/navigation";
import type { Receipt } from "@prisma/client";
import { ensureCsTables } from "@/lib/cs";
import { isAuthenticated } from "@/lib/auth";
import { authEnabled } from "@/lib/session";
import { planFor, labels } from "@/lib/receipt-plan";
import { prisma } from "@/lib/prisma";
import { formatShopDateTimeFull } from "@/lib/time";
import { RECEIPT_TOKEN_RE } from "@/lib/receipts";
import ReceiptDecisionForm from "@/components/ReceiptDecisionForm";
import ReceiptDeliveryForm from "@/components/ReceiptDeliveryForm";

export const metadata = { title: "Semakan resit | ReidBiz" };
export const dynamic = "force-dynamic";

type OrderUi = {
  id: string;
  test: boolean;
  status: string;
  sen: number;
  chatId: string;
  extend: boolean;
  expiresAt: Date | null;
  newEnd: Date | null;
  createdAt: Date;
  reviewedAt: Date | null;
  deliveryStatus: string;
  deliveryError: string;
  deliveredAt: Date | null;
  remind: boolean | null;
};

const STATUS_VIEW: Record<string, { label: string; badge: string }> = {
  pending: { label: "Menunggu semakan", badge: "sb-badge-low-stock" },
  approved: { label: "Diluluskan", badge: "sb-badge-in-stock" },
  rejected: { label: "Ditolak", badge: "sb-badge-out-of-stock" },
  superseded: { label: "Digantikan resit baharu", badge: "sb-badge-neutral" },
};

const DELIVERY_LABEL: Record<string, string> = {
  none: "Belum dihantar",
  pending: "Menunggu penghantaran",
  sending: "Sedang dihantar",
  bridge_accepted: "Diterima bridge, belum disahkan",
  uncertain: "Status penghantaran tidak pasti",
  failed: "Penghantaran gagal",
  delivered: "Serahan disahkan",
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

function ringgit(sen: number): string {
  return `RM${(sen / 100).toFixed(2)}`;
}

export default async function ReceiptPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!authEnabled() || !(await isAuthenticated())) {
    redirect(`/login?next=${encodeURIComponent(`/resit/${token}`)}`);
  }
  if (!RECEIPT_TOKEN_RE.test(token)) notFound();

  let receipt: Receipt | null = null;
  let order: OrderUi | null = null;
  let loadError = false;
  try {
    await ensureCsTables();
    receipt = await prisma.receipt.findUnique({ where: { token } });
    if (receipt) {
      const rows = await prisma.$queryRaw<OrderUi[]>`
        SELECT o."id", o."test", o."status", o."sen", o."chatId", o."extend",
               o."expiresAt", o."newEnd", o."createdAt", o."reviewedAt",
               o."deliveryStatus", o."deliveryError", o."deliveredAt",
               c."remind" AS "remind"
          FROM "CSOrder" o
          LEFT JOIN "CSChat" c ON c."test" = o."test" AND c."chatId" = o."chatId"
         WHERE o."receiptId" = ${receipt.id}
         LIMIT 1
      `;
      order = rows[0] ?? null;
    }
  } catch {
    loadError = true;
  }

  if (loadError) {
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
  const imageSrc = receipt.imageData ? `/api/receipts/${receipt.id}/image?t=${receipt.token}` : "";
  const name = receipt.customerName || "Pelanggan";
  const isLegacy = !order;
  const planSen = order?.sen ?? receipt.quotedSen;
  const plan = planFor(planSen);
  const cover = receipt.status === "pending" && ((order && (order.status === "review" || order.status === "exception")) || !order);
  const mustConfirm = receipt.status === "approved" && order && order.status === "approved" &&
    order.deliveryStatus !== "delivered" && order.deliveryStatus !== "none";
  const canRemind = receipt.status === "approved" && order && order.status === "approved" &&
    order.deliveryStatus === "delivered" && order.chatId.trim() !== "";

  return (
    <Shell>
      <h1 className="rc-title">Semakan resit</h1>
      <p className="rc-sub">
        {name}
        {receipt.amount ? ` · ${receipt.amount}` : ""} · {formatShopDateTimeFull(receipt.createdAt)} MYT
      </p>

      {order?.test ? (
        <div className="sb-alert sb-alert-info rc-test-note" role="note">
          <span>Pesanan ujian. Rekod ini tidak menyentuh stok, jualan atau sewaan sebenar.</span>
        </div>
      ) : null}

      <article className="rc-card">
        <figure className="rc-figure">
          {imageSrc ? (
            <img src={imageSrc} alt={`Resit bayaran daripada ${name}`} width={560} height={800} />
          ) : (
            <div className="rc-figure-empty">Pelanggan hantar mesej tanpa gambar resit.</div>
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
            <dt>Pesanan</dt>
            <dd>{order ? `CS-${order.id.slice(0, 8).toUpperCase()}` : "Tiada pesanan dipadankan"}</dd>
            <dt>Pelan</dt>
            <dd>
              {order?.extend ? "Sambungan · " : ""}
              {plan ? `${labels[plan]} · ${ringgit(planSen)}` : "Belum disahkan"}
            </dd>
            <dt>Jumlah dalam mesej</dt>
            <dd>{receipt.amount || "Tidak dikesan"}</dd>
            <dt>Diterima</dt>
            <dd>{formatShopDateTimeFull(receipt.createdAt)} MYT</dd>
            {order?.newEnd ? (
              <>
                <dt>Tamat selepas diluluskan</dt>
                <dd>{formatShopDateTimeFull(order.newEnd)} MYT</dd>
              </>
            ) : null}
            {order && order.deliveryStatus !== "none" ? (
              <>
                <dt>Serahan</dt>
                <dd>{DELIVERY_LABEL[order.deliveryStatus] ?? order.deliveryStatus}</dd>
              </>
            ) : null}
          </dl>

          {receipt.message ? (
            <div>
              <p className="rc-label">Mesej pelanggan</p>
              <p className="rc-quote">{receipt.message}</p>
            </div>
          ) : null}

          {receipt.status === "pending" && isLegacy ? (
            <div className="rc-result rc-result-rejected" role="note">
              <p className="rc-result-title">Resit lama perlu semakan manual</p>
              <p className="rc-result-copy">
                Tiada tempahan atau pesanan dipadankan. Semak duit masuk dalam penyata bank sebelum
                putuskan. Jangan luluskan sebagai sewa baharu.
              </p>
            </div>
          ) : null}

          {receipt.status === "approved" ? (
            <div className="rc-result rc-result-approved">
              <p className="rc-result-title">Resit diluluskan</p>
              <p className="rc-result-copy">
                {order?.deliveryStatus === "delivered"
                  ? `Serahan disahkan${order.deliveredAt ? ` pada ${formatShopDateTimeFull(order.deliveredAt)} MYT` : ""}. Sewaan bermula atau sambungan dikira semula pada masa pengesahan.`
                  : "Butiran akaun hanya dihantar ke chat pelanggan asal oleh sistem. Sahkan serahan selepas penerima menyemak telefon atau chat."}
              </p>
              {order?.deliveryError ? <p className="rc-quote">Rujukan: {order.deliveryError}</p> : null}
              {receipt.note ? <p className="rc-quote">Nota: {receipt.note}</p> : null}
            </div>
          ) : null}

          {receipt.status === "rejected" ? (
            <div className="rc-result rc-result-rejected">
              <p className="rc-result-title">Resit ditolak</p>
              <p className="rc-result-copy">
                Pelanggan boleh hantar semula gambar pembetulan. Jangan arahkan bayar semula.
              </p>
              {receipt.note ? <p className="rc-quote">Sebab: {receipt.note}</p> : null}
            </div>
          ) : null}

          {receipt.status === "superseded" ? (
            <div className="rc-result">
              <p className="rc-result-title">Resit ini sudah digantikan</p>
              <p className="rc-result-copy">Gunakan resit terbaharu dalam chat pelanggan.</p>
            </div>
          ) : null}
        </div>
      </article>

      {cover && receipt.status === "pending" ? (
        <ReceiptDecisionForm
          token={receipt.token}
          expectedSen={order?.sen ?? receipt.quotedSen}
          test={Boolean(order?.test)}
          expiry={order?.expiresAt ? formatShopDateTimeFull(order.expiresAt) : ""}
          allowApprove={Boolean(order)}
        />
      ) : null}

      {mustConfirm && order ? <ReceiptDeliveryForm token={receipt.token} status={order.deliveryStatus} /> : null}

      {canRemind && order ? <ReceiptDeliveryForm token={receipt.token} status="delivered" defaultRemind={Boolean(order.remind)} /> : null}
    </Shell>
  );
}
