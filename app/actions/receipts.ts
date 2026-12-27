"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { RECEIPT_TOKEN_RE, ensureReceiptTable } from "@/lib/receipts";

export type ReceiptActionState = { error?: string };

export async function decideReceipt(
  _prev: ReceiptActionState,
  formData: FormData,
): Promise<ReceiptActionState> {
  const token = String(formData.get("token") ?? "");
  const decision = String(formData.get("decision") ?? "");
  const note = String(formData.get("note") ?? "").trim().slice(0, 300);

  if (!RECEIPT_TOKEN_RE.test(token)) return { error: "Pautan resit tidak sah." };
  if (decision !== "approved" && decision !== "rejected") return { error: "Keputusan tidak sah." };

  try {
    await ensureReceiptTable();
    const receipt = await prisma.receipt.findUnique({
      where: { token },
      select: { id: true, status: true },
    });
    if (!receipt) return { error: "Resit tidak dijumpai." };
    if (receipt.status !== "pending") return { error: "Resit ini sudah disemak." };

    await prisma.receipt.updateMany({
      where: { id: receipt.id, status: "pending" },
      data: { status: decision, note, reviewedAt: new Date() },
    });
    revalidatePath(`/resit/${token}`);
    return {};
  } catch {
    return { error: "Pangkalan data tidak dapat dicapai. Cuba lagi sekejap." };
  }
}
