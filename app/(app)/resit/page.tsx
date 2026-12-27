import Link from "next/link";
import { redirect } from "next/navigation";
import { setChatTakeover } from "@/app/actions/cs-chat";
import { ensureCsTables } from "@/lib/cs";
import { isAuthenticated } from "@/lib/auth";
import { authEnabled } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { formatShopDateTimeFull } from "@/lib/time";

export const metadata = { title: "Tindakan | ReidBiz" };
export const dynamic = "force-dynamic";

type OrderRow = {
  id: string;
  status: string;
  sen: number;
  customerPhone: string;
  receiptId: number | null;
  kind: "access" | "review" | "exception";
  deliveryStatus: string;
  deliveryError: string;
  createdAt: Date;
  reviewedAt: Date | null;
  expiresAt: Date | null;
  token: string | null;
  customerName: string | null;
  productName: string | null;
  test: boolean;
};

type LegacyRow = {
  id: number;
  token: string;
  customerName: string;
  customerPhone: string;
  quotedSen: number;
  createdAt: Date;
};

type ChatRow = {
  chatId: string;
  customerPhone: string;
  paused: boolean;
  requested: boolean;
  updatedAt: Date;
  test: boolean;
  productName: string | null;
};

type ResetRow = {
  id: number;
  productId: number;
  customerPhone: string;
  endAt: Date;
  productName: string;
  accountEmail: string;
};

function planName(sen: number): string {
  if (sen === 150) return "3 jam";
  if (sen === 350) return "1 hari";
  if (sen === 1900) return "1 minggu";
  if (sen >= 7500) return "1 bulan";
  return "Pelan khas";
}

function ringgit(sen: number): string {
  return `RM${(sen / 100).toFixed(2)}`;
}

function waiting(from: Date, now: Date): string {
  const minutes = Math.max(0, Math.floor((now.getTime() - from.getTime()) / 60000));
  if (minutes < 1) return "Baru masuk";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} jam ${minutes % 60} min`;
  return `${Math.floor(hours / 24)} hari ${hours % 24} jam`;
}

function phoneLabel(phone: string): string {
  return phone ? `+${phone}` : "Tiada nombor";
}

function waLink(phone: string, context: "review" | "access" | "help" | "reset"): string {
  if (!phone) return "";
  const dial = phone.startsWith("0") ? `6${phone}` : phone;
  const text = {
    review: "Hai, saya admin ReidBiz. Saya sedang semak resit anda.",
    access: "Hai, saya admin ReidBiz. Saya nak pastikan akses anda sudah boleh digunakan.",
    help: "Hai, saya admin ReidBiz. Saya ambil alih chat ini untuk bantu.",
    reset: "Hai, saya admin ReidBiz. Akaun sewaan perlu dikemas kini.",
  }[context];
  return `https://wa.me/${dial}?text=${encodeURIComponent(text)}`;
}

function reference(id: string): string {
  return `CS-${id.slice(0, 8).toUpperCase()}`;
}

async function loadOrders(test: boolean): Promise<OrderRow[]> {
  return prisma.$queryRaw<OrderRow[]>`
    SELECT o."id", o."status", o."sen", o."customerPhone", o."receiptId",
           o."deliveryStatus", o."deliveryError", o."createdAt", o."reviewedAt",
           o."expiresAt", o."test", r."token", r."customerName",
           p."name" AS "productName"
      FROM "CSOrder" o
      LEFT JOIN "Receipt" r ON r."id" = o."receiptId"
      LEFT JOIN "Product" p ON p."id" = o."productId" AND o."test" = false
     WHERE o."test" = ${test}
       AND (
         o."status" = 'exception'
         OR (o."status" = 'review' AND r."status" = 'pending')
         OR (o."status" = 'approved' AND o."deliveryStatus" <> 'delivered')
       )
     ORDER BY o."createdAt" ASC
  `.then((rows) =>
    rows.map((row) => ({
      ...row,
      kind: row.status === "approved" ? "access" : row.status === "exception" ? "exception" : "review",
    })),
  );
}

async function loadLegacyPending(): Promise<LegacyRow[]> {
  return prisma.$queryRaw<LegacyRow[]>`
    SELECT r."id", r."token", r."customerName", r."customerPhone",
           r."quotedSen", r."createdAt"
      FROM "Receipt" r
      LEFT JOIN "CSOrder" o ON o."receiptId" = r."id"
     WHERE r."status" = 'pending' AND o."id" IS NULL
     ORDER BY r."createdAt" ASC
  `;
}

async function loadChats(test: boolean): Promise<ChatRow[]> {
  return prisma.$queryRaw<ChatRow[]>`
    SELECT c."chatId", c."customerPhone", c."paused", c."requested",
           c."updatedAt", c."test",
           (SELECT p."name" FROM "CSOrder" o
              LEFT JOIN "Product" p ON p."id" = o."productId"
             WHERE o."test" = c."test" AND o."chatId" = c."chatId"
             ORDER BY o."createdAt" DESC LIMIT 1) AS "productName"
      FROM "CSChat" c
     WHERE c."test" = ${test} AND (c."requested" = true OR c."paused" = true)
     ORDER BY c."updatedAt" ASC
  `;
}

async function loadResets(): Promise<ResetRow[]> {
  return prisma.$queryRaw<ResetRow[]>`
    SELECT r."id", r."productId", r."customerPhone", r."endAt",
           p."name" AS "productName", p."accountEmail"
      FROM "Rental" r
      JOIN "Product" p ON p."id" = r."productId"
     WHERE r."status" = 'active' AND r."endAt" <= now()
     ORDER BY r."endAt" ASC
     LIMIT 20
  `;
}

function OrderCard({ order, now }: { order: OrderRow; now: Date }) {
  const name = order.customerName || "Pelanggan";
  const href = order.token ? `/resit/${order.token}` : "";
  const status = order.kind === "access"
    ? (order.deliveryStatus === "failed" ? "Serahan gagal" : "Akses belum disahkan")
    : order.kind === "exception"
      ? "Bayaran perlu semakan manual"
      : "Resit menunggu";
  const time = formatShopDateTimeFull(order.kind === "access" && order.reviewedAt ? order.reviewedAt : order.createdAt);
  const from = order.kind === "access" && order.reviewedAt ? order.reviewedAt : order.createdAt;
  const whatsapp = waLink(order.customerPhone, order.kind === "review" ? "review" : "access");

  return (
    <article className="csq-card">
      <div className="csq-card-main">
        <div className="csq-card-top">
          <h3 className="csq-name">{name}</h3>
          <span className={`csq-badge ${order.kind === "review" ? "" : "csq-badge-warn"}`}>{status}</span>
          {order.test ? <span className="csq-badge csq-badge-test">Ujian</span> : null}
        </div>
        <dl className="csq-facts">
          <div><dt>Pesanan</dt><dd>{reference(order.id)}</dd></div>
          <div><dt>Pelan</dt><dd>{planName(order.sen)}</dd></div>
          <div><dt>Jumlah</dt><dd>{ringgit(order.sen)}</dd></div>
          <div><dt>Menunggu</dt><dd>{waiting(from, now)}</dd></div>
        </dl>
        <dl className="csq-facts">
          <div><dt>Nombor</dt><dd>{phoneLabel(order.customerPhone)}</dd></div>
          {order.productName ? <div><dt>Akaun</dt><dd>{order.productName}</dd></div> : null}
          <div><dt>Masa</dt><dd>{time} MYT</dd></div>
        </dl>
        {order.deliveryError ? <p className="csq-error">Rujukan serahan: {order.deliveryError}</p> : null}
      </div>
      <div className="csq-actions">
        {href ? (
          <Link className="sb-btn sb-btn-primary" href={href}>
            {order.kind === "review" ? "Buka resit" : "Semak serahan"}
          </Link>
        ) : null}
        {whatsapp && !order.test ? (
          <a className="csq-wa" href={whatsapp} target="_blank" rel="noreferrer">
            Buka WhatsApp
          </a>
        ) : null}
      </div>
    </article>
  );
}

function LegacyCard({ item, now }: { item: LegacyRow; now: Date }) {
  return (
    <article className="csq-card">
      <div className="csq-card-main">
        <div className="csq-card-top">
          <h3 className="csq-name">{item.customerName || "Pelanggan"}</h3>
          <span className="csq-badge csq-badge-warn">Resit lama perlu semakan</span>
        </div>
        <dl className="csq-facts">
          <div><dt>Jumlah</dt><dd>{item.quotedSen ? ringgit(item.quotedSen) : "Belum dikunci"}</dd></div>
          <div><dt>Masuk</dt><dd>{formatShopDateTimeFull(item.createdAt)} MYT</dd></div>
          <div><dt>Menunggu</dt><dd>{waiting(item.createdAt, now)}</dd></div>
        </dl>
        <p className="csq-error">Tiada pesanan ujian atau tempahan dipadankan. Semak duit masuk sebelum putuskan.</p>
      </div>
      <div className="csq-actions">
        <Link className="sb-btn sb-btn-primary" href={`/resit/${item.token}`}>Buka resit</Link>
      </div>
    </article>
  );
}

function ChatCard({ chat, now }: { chat: ChatRow; now: Date }) {
  const label = chat.paused ? "Admin sedang urus" : "Pelanggan minta admin";
  const wa = waLink(chat.customerPhone, "help");
  return (
    <article className="csq-card">
      <div className="csq-card-main">
        <div className="csq-card-top">
          <h3 className="csq-name">{phoneLabel(chat.customerPhone)}</h3>
          <span className={`csq-badge ${chat.paused ? "" : "csq-badge-warn"}`}>{label}</span>
          {chat.test ? <span className="csq-badge csq-badge-test">Ujian</span> : null}
        </div>
        <dl className="csq-facts">
          {chat.productName ? <div><dt>Pesanan</dt><dd>{chat.productName}</dd></div> : null}
          <div><dt>Dikemas kini</dt><dd>{formatShopDateTimeFull(chat.updatedAt)} MYT</dd></div>
          <div><dt>Menunggu</dt><dd>{waiting(chat.updatedAt, now)}</dd></div>
        </dl>
        <p className="csq-section-note">
          {chat.paused ? "Balasan automatik dihentikan untuk chat ini sahaja." : "Balasan automatik masih berjalan sehingga anda ambil alih."}
        </p>
      </div>
      <div className="csq-actions">
        <form action={setChatTakeover} className="csq-inline">
          <input type="hidden" name="chat_id" value={chat.chatId} />
          <input type="hidden" name="test" value={String(chat.test)} />
          <input type="hidden" name="mode" value={chat.paused ? "done" : "takeover"} />
          <button type="submit">{chat.paused ? "Selesai" : "Ambil alih"}</button>
        </form>
        {wa && !chat.test ? (
          <a className="csq-wa" href={wa} target="_blank" rel="noreferrer">Buka WhatsApp</a>
        ) : null}
      </div>
    </article>
  );
}

function ResetCard({ item, now }: { item: ResetRow; now: Date }) {
  const wa = waLink(item.customerPhone, "reset");
  return (
    <article className="csq-card">
      <div className="csq-card-main">
        <div className="csq-card-top">
          <h3 className="csq-name">{item.productName}</h3>
          <span className="csq-badge csq-badge-warn">Sewaan tamat</span>
        </div>
        <dl className="csq-facts">
          <div><dt>Tamat</dt><dd>{formatShopDateTimeFull(item.endAt)} MYT</dd></div>
          <div><dt>Menunggu</dt><dd>{waiting(item.endAt, now)}</dd></div>
          <div><dt>Penyewa</dt><dd>{phoneLabel(item.customerPhone)}</dd></div>
        </dl>
        <p className="csq-section-note">
          Tukar password game dan simpan dalam produk. Jangan ulang reset automatik untuk sewaan yang sama.
        </p>
      </div>
      <div className="csq-actions">
        <Link className="sb-btn sb-btn-primary" href={`/products/${item.productId}/edit`}>Kemas kini akaun</Link>
        {wa ? <a className="csq-wa" href={wa} target="_blank" rel="noreferrer">Buka WhatsApp</a> : null}
      </div>
    </article>
  );
}

function Section({
  title,
  count,
  note,
  children,
  empty,
}: {
  title: string;
  count: number;
  note?: string;
  children: React.ReactNode;
  empty: string;
}) {
  return (
    <section className="csq-section" aria-labelledby={`section-${title.replace(/\s+/g, "-").toLowerCase()}`}>
      <div className="csq-section-head">
        <h2 className="csq-section-title" id={`section-${title.replace(/\s+/g, "-").toLowerCase()}`}>{title}</h2>
        <span className="csq-count">{count}</span>
      </div>
      {note ? <p className="csq-section-note">{note}</p> : null}
      {count ? <div className="csq-list">{children}</div> : <p className="csq-empty">{empty}</p>}
    </section>
  );
}

async function readQueue(now: Date) {
  const [production, test, legacy, chats, resets] = await Promise.all([
    loadOrders(false),
    loadOrders(true),
    loadLegacyPending(),
    loadChats(false),
    loadResets(),
  ]);
  void now;
  return { production, test, legacy, chats, resets };
}

export default async function ResitQueuePage() {
  if (!authEnabled() || !(await isAuthenticated())) redirect("/login?next=%2Fresit");

  const now = new Date();
  let queue: Awaited<ReturnType<typeof readQueue>> | null = null;
  let unavailable = false;
  try {
    await ensureCsTables();
    queue = await readQueue(now);
  } catch {
    unavailable = true;
  }

  if (unavailable || !queue) {
    return (
      <main className="csq-page">
        <header className="csq-head">
          <h1 className="csq-title">Tindakan</h1>
        </header>
        <div className="sb-alert sb-alert-danger" role="alert">
          <span>Senarai pesanan belum dapat dibaca. Pangkalan data mungkin belum siap. Cuba muat semula sebentar lagi.</span>
        </div>
      </main>
    );
  }

  const exceptions = queue.production.filter((o) => o.kind === "exception");
  const access = queue.production.filter((o) => o.kind === "access");
  const review = queue.production.filter((o) => o.kind === "review");
  const urgent = access.length + exceptions.length + review.length + queue.legacy.length;

  const testExceptions = queue.test.filter((o) => o.kind === "exception");
  const testAccess = queue.test.filter((o) => o.kind === "access");
  const testReview = queue.test.filter((o) => o.kind === "review");
  const testTotal = testExceptions.length + testAccess.length + testReview.length;

  return (
    <main className="csq-page">
      <header className="csq-head">
        <h1 className="csq-title">Tindakan</h1>
        <p className="csq-meta">Dikemas kini {formatShopDateTimeFull(now)} MYT</p>
      </header>
      <p className="csq-lede">
        {urgent
          ? `${urgent} pesanan perlu perhatian. Selesaikan yang sudah dibayar tetapi belum dapat akses dahulu.`
          : "Tiada pesanan menunggu tindakan sekarang. Semua bayaran yang direkodkan sudah diputuskan."}
      </p>

      <Section
        title="Akses belum disahkan"
        count={access.length}
        note="Tekan semak serahan hanya selepas penerima mengesahkan butiran atau panduan sudah sampai."
        empty="Tiada pelanggan yang menunggu pengesahan akses."
      >
        {access.map((order) => <OrderCard key={order.id} order={order} now={now} />)}
      </Section>

      <Section
        title="Bayaran perlu semakan manual"
        count={exceptions.length + queue.legacy.length}
        note="Jangan padam atau abaikan wang ini. Rekod keputusan selepas semak penyata bank."
        empty="Tiada bayaran lewat atau luar tempahan menunggu."
      >
        {exceptions.map((order) => <OrderCard key={order.id} order={order} now={now} />)}
        {queue.legacy.map((item) => <LegacyCard key={`legacy-${item.id}`} item={item} now={now} />)}
      </Section>

      <Section
        title="Resit menunggu keputusan"
        count={review.length}
        note="Sahkan rujukan transaksi bank dan jumlah tepat sebelum luluskan."
        empty="Tiada resit menunggu keputusan."
      >
        {review.map((order) => <OrderCard key={order.id} order={order} now={now} />)}
      </Section>

      <Section
        title="Bantuan manusia"
        count={queue.chats.length}
        note="Ambil alih untuk senyapkan balasan automatik bagi chat ini sahaja. Notifikasi transaksi penting tetap berjalan."
        empty="Tiada chat meminta admin."
      >
        {queue.chats.map((chat) => <ChatCard key={`${chat.chatId}-${chat.updatedAt.toString()}`} chat={chat} now={now} />)}
      </Section>

      <Section
        title="Akaun perlu reset"
        count={queue.resets.length}
        note="Sewaan sudah tamat. Tamatkan sesi lama dan simpan password game baharu sebelum sewa seterusnya."
        empty="Tiada akaun yang menunggu reset selepas sewaan tamat."
      >
        {queue.resets.map((item) => <ResetCard key={item.id} item={item} now={now} />)}
      </Section>

      <section className="csq-test" aria-labelledby="csq-test-title">
        <div className="csq-section-head">
          <h2 className="csq-section-title" id="csq-test-title">Ujian terkawal</h2>
          <span className="csq-count">{testTotal}</span>
        </div>
        <p className="csq-section-note">
          Rekod ini diasingkan daripada inventori, jualan dan sewaan sebenar. Tiada akses pelanggan dijana daripada ujian.
        </p>
        {testTotal === 0 ? (
          <p className="csq-empty">Tiada pesanan ujian terbuka.</p>
        ) : (
          <div className="csq-list" style={{ marginTop: 10 }}>
            {testExceptions.map((order) => <OrderCard key={order.id} order={order} now={now} />)}
            {testAccess.map((order) => <OrderCard key={order.id} order={order} now={now} />)}
            {testReview.map((order) => <OrderCard key={order.id} order={order} now={now} />)}
          </div>
        )}
      </section>
    </main>
  );
}
