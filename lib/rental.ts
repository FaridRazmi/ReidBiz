export const DURATION_TYPES = ["3h", "day", "week", "month"] as const;
export type DurationType = (typeof DURATION_TYPES)[number];

export const DURATION_LABELS: Record<DurationType, string> = {
  "3h": "3 Hours",
  day: "1 Day",
  week: "1 Week",
  month: "1 Month",
};

const DURATION_HOURS: Record<DurationType, number> = {
  "3h": 3,
  day: 24,
  week: 168,
  month: 720,
};

export function isDurationType(value: string): value is DurationType {
  return (DURATION_TYPES as readonly string[]).includes(value);
}

export function durationHours(type: DurationType): number {
  return DURATION_HOURS[type];
}

export function rentalEndAt(start: Date, type: DurationType) {
  return new Date(start.getTime() + DURATION_HOURS[type] * 60 * 60 * 1000);
}

export function toLocalInputValue(date: Date) {
  const tz = process.env.SHOP_TIMEZONE || "Asia/Kuala_Lumpur";
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "00";
  const hour = get("hour") === "24" ? "00" : get("hour");
  return `${get("year")}-${get("month")}-${get("day")}T${hour}:${get("minute")}`;
}

type ProductPriceFields = {
  rentalPrice3h: unknown;
  rentalPriceDay: unknown;
  rentalPriceWeek: unknown;
  rentalPriceMonth: unknown;
};

export function priceForProduct(product: ProductPriceFields, type: DurationType): number {
  const map: Record<DurationType, unknown> = {
    "3h": product.rentalPrice3h,
    day: product.rentalPriceDay,
    week: product.rentalPriceWeek,
    month: product.rentalPriceMonth,
  };
  const value = Number(map[type]);
  return Number.isFinite(value) ? value : 0;
}

export function rentalPrices(product: ProductPriceFields): Record<DurationType, number> {
  return {
    "3h": priceForProduct(product, "3h"),
    day: priceForProduct(product, "day"),
    week: priceForProduct(product, "week"),
    month: priceForProduct(product, "month"),
  };
}

/**
 * Hours added on top of the booked duration. A rental that ran 1 day and now
 * ends 2 days after it started carries 24 extra hours.
 */
export function extensionHours(startAt: Date, endAt: Date, type: string) {
  if (!isDurationType(type)) return 0;
  const booked = (endAt.getTime() - startAt.getTime()) / (60 * 60 * 1000);
  return Math.max(0, Math.round(booked - DURATION_HOURS[type]));
}

export function formatDurationHours(hours: number) {
  const minutes = Math.max(0, Math.round(hours * 60));
  const days = Math.floor(minutes / 1440);
  const restHours = Math.floor((minutes % 1440) / 60);
  const restMinutes = minutes % 60;
  const parts: string[] = [];
  if (days > 0) parts.push(`${days}d`);
  if (restHours > 0) parts.push(`${restHours}h`);
  if (days === 0 && restMinutes > 0) parts.push(`${restMinutes}m`);
  return parts.length > 0 ? parts.join(" ") : "0m";
}

/**
 * Where added time starts counting: the current end date while the rental is
 * still running, or now when it already ended and the owner is reviving it.
 */
export function extensionBase(endAt: Date, now: Date = new Date()) {
  return endAt.getTime() > now.getTime() ? endAt : now;
}

export function formatRemaining(endAt: Date, now: Date = new Date()) {
  const ms = endAt.getTime() - now.getTime();
  if (ms <= 0) return "Ended";
  const totalMinutes = Math.floor(ms / 60000);
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

export const EXPIRY_WARNING_DAYS = 3;

export type AccountExpiryStatus = "none" | "active" | "expiring" | "expired";

export function accountExpiryStatus(
  expiry: Date | null | undefined,
  now: Date = new Date(),
): AccountExpiryStatus {
  if (!expiry) return "none";
  const diffMs = expiry.getTime() - now.getTime();
  if (diffMs < 0) return "expired";
  if (diffMs <= EXPIRY_WARNING_DAYS * 24 * 60 * 60 * 1000) return "expiring";
  return "active";
}

export function daysUntil(date: Date, now: Date = new Date()) {
  return Math.ceil((date.getTime() - now.getTime()) / (24 * 60 * 60 * 1000));
}

/**
 * Satu bulan dari tarikh tertentu, kekal hari yang sama (clamp hujung bulan
 * pendek, contohnya 31 Mar → 30 Apr).
 */
export function addOneMonth(date: Date): Date {
  const d = new Date(date.getTime());
  const day = d.getUTCDate();
  d.setUTCMonth(d.getUTCMonth() + 1);
  if (d.getUTCDate() < day) d.setUTCDate(0);
  return d;
}

/**
 * Tempoh langganan semasa bagi satu akaun rentable. Akaun boleh langgan pada
 * mana-mana tarikh, jadi kitaran ikut tarikh langganan sendiri, bukan bulan
 * kalendar. Tempoh = tarikh mula langganan sampai expiry, dengan tarikh mula
 * dianggap expiry tolak satu bulan. Kalau tiada expiry, gunakan kitaran pertama
 * dari createdAt. Kalau expiry sudah lepas, tempoh terakhir dipulangkan.
 */
export function subscriptionPeriod(
  expiry: Date | null | undefined,
  createdAt: Date,
  now: Date = new Date(),
): { start: Date; end: Date; expired: boolean } {
  const end = expiry ?? addOneMonth(createdAt);
  const start = addOneMonth(end);
  return { start, end, expired: end.getTime() <= now.getTime() };
}

/**
 * Bilangan tempoh langganan penuh sejak akaun mula di langgan. Modal lifetime
 * = kos bulanan × bilangan tempoh ini, bukan bilangan bulan kalendar. Kiraan
 * berjalan dari tarikh langganan terawal (createdAt, atau mula tempoh semasa
 * mana-mana yang lebih awal) sampai sekarang, satu kitaran addOneMonth.
 */
export function subscriptionPeriodsElapsed(
  expiry: Date | null | undefined,
  createdAt: Date,
  now: Date = new Date(),
): number {
  const { start, end } = subscriptionPeriod(expiry, createdAt, now);
  const origin = start.getTime() < createdAt.getTime() ? start : createdAt;
  let cursor = origin;
  let periods = 0;
  while (cursor.getTime() < now.getTime() && periods < 1200) {
    cursor = addOneMonth(cursor);
    periods += 1;
  }
  return Math.max(1, periods);
}
