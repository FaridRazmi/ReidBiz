import { prisma } from "@/lib/prisma";
import { botAuthorized, jsonResponse } from "@/lib/receipts";
import { allowTestPhone, ensureCsTables, isValidCustomerPhone } from "@/lib/cs";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  if (!botAuthorized(request)) return jsonResponse({ ok: false, error: "unauthorized" }, 401);

  let body: Record<string, unknown>;
  try {
    const parsed = (await request.json()) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return jsonResponse({ ok: false, reason: "invalid_json" }, 400);
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return jsonResponse({ ok: false, reason: "invalid_json" }, 400);
  }

  const phone = isValidCustomerPhone(body.phone ?? body.testPhone);
  if (!phone) return jsonResponse({ ok: false, reason: "phone" }, 400);

  try {
    await ensureCsTables();
    const saved = await allowTestPhone(prisma, phone);
    await prisma.$executeRaw`
      INSERT INTO "CSAudit" (actor, action, reason)
      VALUES ('admin', 'allowed_phone_added', ${phone})`;
    return jsonResponse({ ok: true, testPhone: saved.testPhone, allowed: true });
  } catch {
    return jsonResponse({ ok: false, reason: "database" }, 503);
  }
}
