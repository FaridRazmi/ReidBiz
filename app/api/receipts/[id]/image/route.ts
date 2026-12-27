import { isAuthenticated } from "@/lib/auth";
import { authEnabled } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { RECEIPT_TOKEN_RE, sameSecret } from "@/lib/receipts";

export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!authEnabled() || !(await isAuthenticated())) return new Response("Unauthorized", { status: 401 });
  const { id } = await params;
  const receiptId = Number(id);
  if (!Number.isInteger(receiptId) || receiptId <= 0) return new Response("Not found", { status: 404 });

  const token = new URL(request.url).searchParams.get("t") ?? "";
  if (!RECEIPT_TOKEN_RE.test(token)) return new Response("Not found", { status: 404 });

  try {
    const receipt = await prisma.receipt.findUnique({
      where: { id: receiptId },
      select: { token: true, imageData: true, imageMime: true },
    });
    if (!receipt || !receipt.imageData || !sameSecret(token, receipt.token)) {
      return new Response("Not found", { status: 404 });
    }
    return new Response(new Uint8Array(receipt.imageData), {
      headers: {
        "content-type": receipt.imageMime || "image/jpeg",
        "cache-control": "private, no-store",
      },
    });
  } catch {
    return new Response("Not available", { status: 503 });
  }
}
