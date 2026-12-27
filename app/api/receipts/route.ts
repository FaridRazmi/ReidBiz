import { activeRental, matchReceipt } from "@/lib/receipt-plan";
import { priceForProduct } from "@/lib/rental";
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

  if (body.action === "quote") {
    const renewal = body.extend === true;
    const rental = renewal ? await activeRental(customerPhone) : null;
    if (renewal && !rental) return jsonResponse({ reason: "manual" });
    let sen = Number(body.sen);
    if (body.month === true) {
      if (rental) sen = Math.round(priceForProduct(rental.product, "month") * 100);
      else {
        const rows = await prisma.product.findMany({where:{user:{username:"owner"},isRentable:true,quantity:{gt:0}},orderBy:{rentalPriceMonth:"asc"}});
        for (const p of rows) {
          const price = Math.round(priceForProduct(p,"month")*100);
          if (price >= 7500 && (await matchReceipt({quotedSen:price,amount:""})).product) return jsonResponse({sen:price});
        }
        return jsonResponse({ reason: "full" });
      }
      if (sen < 7500) return jsonResponse({ reason: "manual" });
    }
    if (!Number.isInteger(sen) || sen <= 0) return jsonResponse({ reason: "plan" });
    const match = await matchReceipt({quotedSen:sen,amount:"",customerPhone,rentalId:rental?.id});
    return jsonResponse(match.product ? {sen,rentalId:rental?.id} : { reason: renewal ? "manual" : "full" });
  }
  if (body.rentalId != null && (!Number.isSafeInteger(body.rentalId) || Number(body.rentalId) <= 0)) return jsonResponse({error:"invalid rental"},400);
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
        rentalId: typeof body.rentalId === "number" ? body.rentalId : null,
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