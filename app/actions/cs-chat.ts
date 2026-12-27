"use server";

import { revalidatePath } from "next/cache";
import { requireOwner } from "@/lib/auth";
import { ensureCsTables } from "@/lib/cs";
import { prisma } from "@/lib/prisma";

export async function setChatTakeover(formData: FormData): Promise<void> {
  const owner = await requireOwner();
  const chatId = String(formData.get("chat_id") ?? "").trim().slice(0, 160);
  const test = formData.get("test") === "true";
  const mode = String(formData.get("mode") ?? "");
  if (!chatId || (mode !== "takeover" && mode !== "done")) return;
  await ensureCsTables();

  const paused = mode === "takeover";
  const changed = await prisma.$executeRaw`
    UPDATE "CSChat"
       SET "paused" = ${paused}, "requested" = false, "updatedAt" = now()
     WHERE "test" = ${test} AND "chatId" = ${chatId}
  `;
  if (changed) {
    await prisma.$executeRaw`
      INSERT INTO "CSAudit" ("orderId", "receiptId", "actor", "action", "reason")
      VALUES (NULL, NULL, ${owner.username}, ${paused ? "chat_takeover" : "chat_done"}, ${chatId})
    `;
  }
  revalidatePath("/resit");
}
