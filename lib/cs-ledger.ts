export const CS_LOCK_KEY = 72639124;

const AMOUNT_RE = /^(?:RM\s*)?(\d{1,7})(?:[.,](\d{1,2}))?$/i;
const REF_RE = /^[A-Z0-9][A-Z0-9 /._-]{5,79}$/;

export type DeliveryState = "none" | "pending" | "sending" | "bridge_accepted" | "uncertain" | "failed" | "delivered";

export function resolveDeliveryStatus(
  requested: string,
  messageId: string,
): "bridge_accepted" | "uncertain" | "failed" {
  if (requested === "failed") return "failed";
  if (requested === "bridge_accepted" && messageId.trim()) return "bridge_accepted";
  return "uncertain";
}

export function validBankRef(normalized: string): boolean {
  const compact = normalized.replace(/[^A-Z0-9]/g, "");
  return REF_RE.test(normalized) && compact.length >= 6 && /\d/.test(compact);
}

export function parseRinggitSen(value: unknown): number | null {
  const match = AMOUNT_RE.exec(String(value ?? "").trim());
  if (!match) return null;
  const ringgit = Number(match[1]);
  const cents = Number((match[2] ?? "").padEnd(2, "0") || "0");
  if (!Number.isSafeInteger(ringgit) || !Number.isSafeInteger(cents)) return null;
  return ringgit * 100 + cents;
}

export function formatRinggit(sen: number): string {
  return `RM${(sen / 100).toFixed(2)}`;
}

export function extensionShift(newEnd: Date, reviewedAt: Date, confirmedAt: Date): Date {
  const delay = Math.max(0, confirmedAt.getTime() - reviewedAt.getTime());
  return new Date(newEnd.getTime() + delay);
}

export function validReminderTransition(prev: boolean, next: boolean): boolean {
  return prev === next || (!prev && next) || (prev && !next);
}
