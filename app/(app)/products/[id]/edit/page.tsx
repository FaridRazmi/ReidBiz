import { notFound } from "next/navigation";
import { saveRotationMapping } from "@/app/actions/rotation-mapping";
import ProductForm from "@/components/ProductForm";
import { ensureCsTables, getRotationMapping } from "@/lib/cs";
import { prisma } from "@/lib/prisma";
import { getSessionUser } from "@/lib/auth";
import { toNumber } from "@/lib/format";
import { toLocalInputValue } from "@/lib/rental";
import { formatShopDateTimeFull } from "@/lib/time";

export const metadata = { title: "Edit Product | ReidBiz" };
export const dynamic = "force-dynamic";

export default async function EditProductPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const user = await getSessionUser();

  const { id } = await params;
  const product = await prisma.product.findFirst({
    where: { id: Number(id), userId: user.id },
  });
  if (!product) notFound();

  let mapping = null;
  try {
    await ensureCsTables();
    mapping = await getRotationMapping(prisma, product.id);
  } catch {
    mapping = null;
  }
  const currentEmail = product.accountEmail.trim().toLowerCase();
  const mappingCurrent = Boolean(mapping && currentEmail && mapping.email.toLowerCase() === currentEmail && mapping.verifiedAt);

  return (
    <>
      <ProductForm
      mode="edit"
      product={{
        id: product.id,
        name: product.name,
        quantity: product.quantity,
        buyingPrice: toNumber(product.buyingPrice).toString(),
        sellingPrice: toNumber(product.sellingPrice).toString(),
        isRentable: product.isRentable,
        rentalPrice3h:
          product.rentalPrice3h == null ? "" : toNumber(product.rentalPrice3h).toString(),
        rentalPriceDay:
          product.rentalPriceDay == null ? "" : toNumber(product.rentalPriceDay).toString(),
        rentalPriceWeek:
          product.rentalPriceWeek == null ? "" : toNumber(product.rentalPriceWeek).toString(),
        rentalPriceMonth:
          product.rentalPriceMonth == null ? "" : toNumber(product.rentalPriceMonth).toString(),
        accountExpiryDate:
          product.accountExpiryDate == null
            ? ""
            : toLocalInputValue(product.accountExpiryDate).slice(0, 10),
        accountEmail: product.accountEmail,
        accountPassword: product.accountPassword,
        accountNote: product.accountNote,
      }}
    />
      {product.isRentable ? (
        <section className="csq-page" style={{ marginTop: 20 }} aria-labelledby="rotation-map-title">
          <div className="csq-card">
            <div className="csq-card-main">
              <h2 className="csq-section-title" id="rotation-map-title">Reset akaun selepas sewa tamat</h2>
              <p className="csq-section-note">
                Reset automatik hanya boleh dihantar jika e-mel lesen game untuk produk ini disahkan oleh pemilik.
                Bot tidak membaca inbox dan tidak menukar password. Farid tetap tamatkan sesi lama dan simpan
                password baharu di sini.
              </p>
              {currentEmail ? (
                <p className="csq-section-note">
                  E-mel semasa: <strong>{currentEmail}</strong>.{" "}
                  {mappingCurrent && mapping?.verifiedAt
                    ? `Disahkan ${mapping.verifiedBy || "pemilik"} pada ${formatShopDateTimeFull(mapping.verifiedAt)} MYT.`
                    : "Belum disahkan untuk e-mel semasa."}
                </p>
              ) : (
                <p className="csq-error">Isi e-mel akaun game dan simpan produk sebelum mengesahkan padanan.</p>
              )}
              <form action={saveRotationMapping}>
                <input type="hidden" name="product_id" value={product.id} />
                <label className="rc-check">
                  <input type="checkbox" name="verified" defaultChecked={mappingCurrent} disabled={!currentEmail} />
                  <span>
                    Saya pemilik akaun dan sahkan e-mel di atas ialah akaun game betul untuk produk ini.
                  </span>
                </label>
                <button
                  type="submit"
                  className="sb-btn sb-btn-secondary sb-btn-lg"
                  disabled={!currentEmail}
                >
                  Simpan pengesahan padanan
                </button>
              </form>
            </div>
          </div>
        </section>
      ) : null}
    </>
  );
}
