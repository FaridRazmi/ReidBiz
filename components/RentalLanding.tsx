import { issuedAccounts } from "@/lib/rotation";
import { prisma } from "@/lib/prisma";
import { rm, toNumber } from "@/lib/format";
import PaymentQr from "@/components/PaymentQr";

const WHATSAPP_NUMBER = "60166035710";
const WHATSAPP_LABEL = "016-603 5710";
const WHATSAPP_HREF = `https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(
  "Saya nak sewa akaun cloud game. Slot apa yang kosong sekarang?",
)}`;
const QR_SRC = "/images/tng-qr.png";

type Slot = {
  id: number;
  available: boolean;
  month: number | null;
};

type Tier = {
  label: string;
  note: string;
  price: number | null;
};

function formatPrice(value: number) {
  return Number.isInteger(value) ? rm(value) : rm(value, { decimals: 2 });
}

function minPrice(products: { p: number | null }[]): number | null {
  const values = products
    .map((item) => item.p)
    .filter((value): value is number => value !== null && value > 0);
  return values.length > 0 ? Math.min(...values) : null;
}

async function loadAvailability() {
  try {
    const owner = await prisma.user.findUnique({
      where: { username: "owner" },
      select: { id: true },
    });
    if (!owner) return { ok: true as const, slots: [] as Slot[], tiers: [] as Tier[] };

    const issued = await issuedAccounts();
    const now = new Date();
    const [products, activeRentals] = await Promise.all([
      prisma.product.findMany({
        where: { userId: owner.id, isRentable: true },
        orderBy: { id: "asc" },
        select: {
          id: true,
          quantity: true,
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

    const slots: Slot[] = products.map((product) => {
      const month = product.rentalPriceMonth ? toNumber(product.rentalPriceMonth) : null;
      return {
        id: product.id,
        available: !issued.has(product.id) && product.quantity > 0 && !(activeByProduct.get(product.id) ?? 0),
        month: month && month > 0 ? month : null,
      };
    });

    const tiers: Tier[] = [
      {
        label: "3 jam",
        note: "Sesi pendek untuk cuba dulu",
        price: minPrice(products.map((p) => ({ p: p.rentalPrice3h ? toNumber(p.rentalPrice3h) : null }))),
      },
      {
        label: "1 hari",
        note: "Main sepanjang hari",
        price: minPrice(products.map((p) => ({ p: p.rentalPriceDay ? toNumber(p.rentalPriceDay) : null }))),
      },
      {
        label: "1 minggu",
        note: "7 hari dari masa aktif",
        price: minPrice(products.map((p) => ({ p: p.rentalPriceWeek ? toNumber(p.rentalPriceWeek) : null }))),
      },
      {
        label: "1 bulan",
        note: "Harga ikut akaun yang dipilih",
        price: minPrice(products.map((p) => ({ p: p.rentalPriceMonth ? toNumber(p.rentalPriceMonth) : null }))),
      },
    ];

    return { ok: true as const, slots, tiers };
  } catch {
    return { ok: false as const, slots: [] as Slot[], tiers: [] as Tier[] };
  }
}

export default async function RentalLanding() {
  const { ok, slots, tiers } = await loadAvailability();
  const freeSlots = slots.filter((slot) => slot.available).length;
  const monthPrices = slots
    .map((slot) => slot.month)
    .filter((value): value is number => value !== null);
  const monthRange =
    monthPrices.length > 0 && Math.max(...monthPrices) !== Math.min(...monthPrices)
      ? `dari ${formatPrice(Math.min(...monthPrices))}`
      : null;

  return (
    <div className="rl-page">
      <header className="rl-header">
        <div className="rl-wrap rl-header-inner">
          <a className="rl-brand" href="#atas">
            <img src="/icons/icon-192.png" alt="" width={30} height={30} />
            <span>ReidBiz</span>
          </a>
          <nav className="rl-nav" aria-label="Navigasi halaman">
            <a href="#harga">Harga</a>
            <a href="#cara">Cara sewa</a>
            <a href="#bayar">Bayar</a>
            <a href="#syarat">Syarat</a>
          </nav>
          <a
            className="rl-btn rl-btn-primary rl-btn-sm"
            href={WHATSAPP_HREF}
            target="_blank"
            rel="noopener noreferrer"
          >
            WhatsApp
          </a>
        </div>
      </header>

      <main id="atas">
        <section className="rl-wrap rl-hero">
          <div className="rl-hero-copy">
            <p className="rl-kicker">Cloud game rental</p>
            <h1>Sewa akaun cloud game, mula {tiers[0]?.price ? formatPrice(tiers[0].price) : "RM 1.50"}.</h1>
            <p className="rl-lede">
              Satu akaun untuk satu pelanggan pada satu masa. Bayar melalui QR Touch n Go
              eWallet, butiran akaun dihantar di WhatsApp selepas bayaran disahkan.
            </p>
            <div className="rl-actions">
              <a
                className="rl-btn rl-btn-primary"
                href={WHATSAPP_HREF}
                target="_blank"
                rel="noopener noreferrer"
              >
                Tempah slot di WhatsApp
              </a>
              <a className="rl-btn rl-btn-quiet" href="#harga">
                Lihat harga
              </a>
            </div>
            <ul className="rl-facts">
              <li>QR Touch n Go eWallet</li>
              <li>Tiada refund</li>
              <li>Password ditukar selepas tempoh tamat</li>
            </ul>
          </div>

          <aside className="rl-slots" aria-label="Status slot semasa">
            <div className="rl-slots-head">
              <span className="rl-slots-title">Slot semasa</span>
              {ok && slots.length > 0 && (
                <span className="rl-slots-count">
                  {freeSlots} / {slots.length} kosong
                </span>
              )}
            </div>
            {!ok ? (
              <p className="rl-slots-note">
                Status slot tidak dapat disemak sekarang. WhatsApp untuk semak kekosongan.
              </p>
            ) : slots.length === 0 ? (
              <p className="rl-slots-note">
                Tiada slot disenaraikan buat masa ini. WhatsApp untuk semak jadual
                seterusnya.
              </p>
            ) : (
              <ul className="rl-slot-list">
                {slots.map((slot, index) => (
                  <li key={slot.id} className="rl-slot-row">
                    <span className="rl-slot-name">Akaun {index + 1}</span>
                    <span className={`rl-pill ${slot.available ? "rl-pill-free" : "rl-pill-busy"}`}>
                      {slot.available ? "Kosong" : "Disewa"}
                    </span>
                    <span className="rl-slot-price">
                      {slot.month ? `${formatPrice(slot.month)} / bulan` : "Harga di WhatsApp"}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            <p className="rl-slots-foot">Status dikira semasa halaman ini dibuka.</p>
          </aside>
        </section>

        <section id="harga" className="rl-wrap rl-section">
          <div className="rl-section-head">
            <h2>Harga sewa</h2>
            <p>Harga sebenar daripada senarai akaun yang aktif. Slot terhad, satu akaun satu pelanggan.</p>
          </div>
          {ok && tiers.length > 0 ? (
            <div className="rl-price-table" role="table" aria-label="Harga sewa mengikut tempoh">
              <div className="rl-price-row rl-price-head" role="row">
                <span role="columnheader">Tempoh</span>
                <span role="columnheader">Harga</span>
              </div>
              {tiers.map((tier) => (
                <div key={tier.label} className="rl-price-row" role="row">
                  <div role="cell">
                    <span className="rl-price-label">{tier.label}</span>
                    <span className="rl-price-note">{tier.note}</span>
                  </div>
                  <span role="cell" className="rl-price-value">
                    {tier.price
                      ? tier.label === "1 bulan" && monthRange
                        ? monthRange
                        : formatPrice(tier.price)
                      : "Di WhatsApp"}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <p className="rl-empty">
              Harga tidak dapat dimuatkan sekarang. WhatsApp untuk sebut harga semasa.
            </p>
          )}
        </section>

        <section id="cara" className="rl-wrap rl-section">
          <div className="rl-section-head">
            <h2>Cara sewa</h2>
            <p>Empat langkah dari WhatsApp sampai boleh main.</p>
          </div>
          <ol className="rl-steps">
            <li>
              <span className="rl-step-num" aria-hidden="true">01</span>
              <h3>WhatsApp kami</h3>
              <p>Beritahu tempoh sewa dan bila anda nak mula. Kami semak slot yang kosong.</p>
            </li>
            <li>
              <span className="rl-step-num" aria-hidden="true">02</span>
              <h3>Bayar QR Touch n Go</h3>
              <p>Scan QR di bahagian bayaran, semak nama penerima dan jumlah, kemudian bayar.</p>
            </li>
            <li>
              <span className="rl-step-num" aria-hidden="true">03</span>
              <h3>Hantar resit</h3>
              <p>Hantar tangkapan skrin resit di WhatsApp. Butiran akaun diberi selepas bayaran disahkan.</p>
            </li>
            <li>
              <span className="rl-step-num" aria-hidden="true">04</span>
              <h3>Main sampai tamat tempoh</h3>
              <p>Akaun aktif untuk tempoh yang dibayar. Password ditukar selepas tempoh tamat.</p>
            </li>
          </ol>
        </section>

        <section id="bayar" className="rl-wrap rl-section">
          <div className="rl-section-head">
            <h2>Bayaran QR Touch n Go eWallet</h2>
            <p>Scan QR di bawah dengan Touch n Go eWallet, kemudian hantar resit di WhatsApp.</p>
          </div>
          <div className="rl-pay-grid">
            <div className="rl-pay-card">
              <PaymentQr src={QR_SRC} whatsappHref={WHATSAPP_HREF} />
              <p className="rl-pay-card-note">Touch n Go eWallet · {WHATSAPP_LABEL}</p>
            </div>
            <div className="rl-pay-side">
              <ol className="rl-pay-steps">
                <li>Buka Touch n Go eWallet dan tekan ikon Scan.</li>
                <li>Scan QR di sebelah.</li>
                <li>Semak nama penerima dan jumlah sebelum tekan Bayar.</li>
                <li>Simpan resit dan hantar di WhatsApp {WHATSAPP_LABEL}.</li>
              </ol>
              <div className="rl-norefund">
                <h3>Tiada refund</h3>
                <p>
                  Bayaran yang sudah dibuat tidak dikembalikan, termasuk jika anda berhenti
                  awal. Pastikan tempoh sewa, jumlah dan kestabilan line anda betul sebelum
                  bayar.
                </p>
              </div>
            </div>
          </div>
        </section>

        <section id="syarat" className="rl-wrap rl-section">
          <div className="rl-section-head">
            <h2>Syarat sewa</h2>
          </div>
          <ul className="rl-terms">
            <li>
              <h3>Line internet</h3>
              <p>Perlu 45 Mbps ke atas, latency rendah dan ping stabil. Line yang tidak cukup stabil akan menyebabkan lag.</p>
            </li>
            <li>
              <h3>Satu slot satu pelanggan</h3>
              <p>Satu akaun hanya disewa kepada seorang pelanggan pada satu masa, ikut tempoh yang dibayar.</p>
            </li>
            <li>
              <h3>Password ditukar</h3>
              <p>Password akaun ditukar selepas setiap tempoh sewa tamat.</p>
            </li>
            <li>
              <h3>Tiada refund</h3>
              <p>Semua bayaran muktamad. Tidak ada bayaran balik selepas transaksi dibuat.</p>
            </li>
          </ul>
        </section>

        <section className="rl-contact">
          <div className="rl-wrap rl-contact-inner">
            <div>
              <h2>Nak mula sekarang?</h2>
              <p>WhatsApp {WHATSAPP_LABEL} untuk semak slot yang kosong dan buat tempahan.</p>
            </div>
            <a
              className="rl-btn rl-btn-emerald rl-btn-lg"
              href={WHATSAPP_HREF}
              target="_blank"
              rel="noopener noreferrer"
            >
              WhatsApp {WHATSAPP_LABEL}
            </a>
          </div>
        </section>
      </main>

      <footer className="rl-footer">
        <div className="rl-wrap rl-footer-inner">
          <span>ReidBiz · Cloud game rental</span>
          <a href={WHATSAPP_HREF} target="_blank" rel="noopener noreferrer">
            WhatsApp {WHATSAPP_LABEL}
          </a>
        </div>
      </footer>

      <div className="rl-mobile-cta">
        <a
          className="rl-btn rl-btn-emerald"
          href={WHATSAPP_HREF}
          target="_blank"
          rel="noopener noreferrer"
        >
          Tempah di WhatsApp
        </a>
      </div>
    </div>
  );
}
