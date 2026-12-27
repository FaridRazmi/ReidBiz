import { botAuthorized, jsonResponse } from "@/lib/receipts";
import { handleReceiptAction } from "@/lib/cs-service";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  if (!botAuthorized(request)) return jsonResponse({ ok: false, reason: "unauthorized" }, 401);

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

  const result = await handleReceiptAction(body);
  return jsonResponse(result.body, result.status ?? 200);
}
