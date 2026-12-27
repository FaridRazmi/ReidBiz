import { randomBytes, timingSafeEqual } from "node:crypto";

export const RECEIPT_TOKEN_RE = /^[a-f0-9]{32}$/;

export function newReceiptToken(): string {
  return randomBytes(16).toString("hex");
}

export function sameSecret(
  given: string | null | undefined,
  expected: string | null | undefined,
): boolean {
  if (!given || !expected) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Bot-only endpoints accept the shared header secret; no cookie needed. */
export function botAuthorized(request: Request): boolean {
  return sameSecret(request.headers.get("x-bot-secret"), process.env.CS_BOT_SECRET);
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

export function digitsOnly(value: unknown): string {
  return String(value ?? "").replace(/\D/g, "");
}
