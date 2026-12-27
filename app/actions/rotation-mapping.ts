"use server";

import { revalidatePath } from "next/cache";
import { requireOwner } from "@/lib/auth";
import { ensureCsTables, setRotationMapping } from "@/lib/cs";
import { prisma } from "@/lib/prisma";

export async function saveRotationMapping(formData: FormData): Promise<void> {
  const owner = await requireOwner();
  const productId = Number(formData.get("product_id"));
  const verified = formData.get("verified") === "on";
  if (!Number.isSafeInteger(productId) || productId <= 0) return;

  await ensureCsTables();
  const product = await prisma.product.findFirst({
    where: { id: productId, user: { username: "owner" } },
    select: { id: true, accountEmail: true, isRentable: true },
  });
  if (!product || !product.isRentable) return;

  const email = product.accountEmail.trim().toLowerCase();
  if (verified && email) {
    await setRotationMapping(prisma, { productId, email, verifiedBy: owner.username });
  } else {
    await prisma.$executeRaw`DELETE FROM "CSRotationMapping" WHERE "productId" = ${productId}`;
  }

  await prisma.$executeRaw`
    INSERT INTO "CSAudit" ("orderId", "receiptId", "actor", "action", "reason")
    VALUES (NULL, NULL, ${owner.username}, ${verified && email ? "rotation_mapping_on" : "rotation_mapping_off"}, ${`product ${productId}`})
  `;
  revalidatePath(`/products/${productId}/edit`);
}
