import { prisma } from "@/lib/prisma";
import { botAuthorized, digitsOnly, ensureReceiptTable, jsonResponse, newReceiptToken } from "@/lib/receipts";

export const dynamic = "force-dynamic";

const MAX_IMAGE_BYTES = 3_000_000;

function clean(value: unknown, max: number): string {
  return String(value ?? "").trim().slice(0, max);
}

export async function POST(request: Request) {
  if (!botAuthorized(request)) return jsonResponse({ error: "unauthorized" }, 401);

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return jsonResponse({ error: "invalid json" }, 400);
  }

  const customerPhone = digitsOnly(body.customerPhone);
  if (!customerPhone) return jsonResponse({ error: "customerPhone required" }, 400);

  let imageData: Uint8Array<ArrayBuffer> | null = null;
  let imageMime = "image/jpeg";
  const rawImage = typeof body.imageBase64 === "string" ? body.imageBase64 : "";
  if (rawImage) {
    try {
      const stripped = rawImage.includes(",") ? rawImage.slice(rawImage.indexOf(",") + 1) : rawImage;
      const decoded = Buffer.from(stripped, "base64");
      if (decoded.length > 0 && decoded.length <= MAX_IMAGE_BYTES) {
        imageData = new Uint8Array(decoded);
        const mime = clean(body.imageMime, 40);
        if (mime.startsWith("image/")) imageMime = mime;
      }
    } catch {
      imageData = null;
    }
  }

  try {
    await ensureReceiptTable();
    const receipt = await prisma.receipt.create({
      data: {
        token: newReceiptToken(),
        customerName: clean(body.customerName, 120),
        customerPhone,
        chatId: clean(body.chatId, 120),
        quotedSen: typeof body.quotedSen === "number" && Number.isInteger(body.quotedSen) && body.quotedSen > 0 && body.quotedSen < 1000000 ? body.quotedSen : 0,
        amount: clean(body.amount, 40),
        message: clean(body.message, 1000),
        imageData,
        imageMime,
      },
      select: { id: true, token: true },
    });
    return jsonResponse({ ok: true, id: receipt.id, token: receipt.token });
  } catch (error) {
    console.error("receipt create failed", error);
    return jsonResponse({ error: "database unavailable" }, 500);
  }
}