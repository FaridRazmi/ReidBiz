import { createHash } from "node:crypto";
import type { DurationType } from "@/lib/rental";

export type CsLang = "bm" | "en";
export type CsOrderStatus = "held" | "review" | "approved" | "rejected" | "expired" | "cancelled" | "exception";
export type CsDeliveryStatus = "none" | "pending" | "bridge_accepted" | "delivered" | "failed";

export const CS_HOLD_MS = 10 * 60 * 1000;
export const CS_MONTH_MIN_SEN = 7500;

export function credentialHash(value: unknown) {
  return createHash("sha256").update(String(value ?? "").trim(), "utf8").digest("hex");
}

export function emailFingerprint(value: unknown) {
  return createHash("sha256").update(String(value ?? "").trim().toLowerCase(), "utf8").digest("hex");
}

export type CSTestProduct = {
  id: number;
  name: string;
  accountEmail: string;
  accountPassword: string;
  accountNote: string;
  price3hSen: number;
  priceDaySen: number;
  priceWeekSen: number;
  priceMonthSen: number;
  enabled: boolean;
  issued: boolean;
  accountExpiryDate: Date | null;
};

export type CSTestRental = {
  id: number;
  productId: number;
  customerPhone: string;
  chatId: string;
  durationType: string;
  status: string;
  startAt: Date;
  endAt: Date;
};

export function normalizeLang(value: unknown, fallback: CsLang = "bm"): CsLang {
  return value === "en" || value === "bm" ? value : fallback;
}

export function planFor(sen: number): DurationType | null {
  if (sen === 150) return "3h";
  if (sen === 350) return "day";
  if (sen === 1900) return "week";
  return sen >= CS_MONTH_MIN_SEN ? "month" : null;
}

export const labels = { "3h": "3 jam", day: "1 hari", week: "1 minggu", month: "1 bulan" };

export type SubmitMessageKey = "receiptOk" | "receiptCorrection" | "receiptLate" | "receiptManual";

export type SubmitPlan = {
  status: "review" | "exception";
  messageKey: SubmitMessageKey;
  auditAction: string;
  needsReacquire: boolean;
};

export function planSubmitTransition(status: CsOrderStatus, heldActive = false): SubmitPlan {
  if (status === "approved") {
    return { status: "review", messageKey: "receiptOk", auditAction: "already_approved", needsReacquire: false };
  }
  if (status === "rejected") {
    return { status: "review", messageKey: "receiptCorrection", auditAction: "resubmit_reacquired", needsReacquire: true };
  }
  if (status === "review") {
    return { status: "review", messageKey: "receiptCorrection", auditAction: "resubmit", needsReacquire: false };
  }
  if (status === "exception") {
    return { status: "exception", messageKey: "receiptManual", auditAction: "resubmit_exception", needsReacquire: false };
  }
  if (status === "held" && heldActive) {
    return { status: "review", messageKey: "receiptOk", auditAction: "submit", needsReacquire: false };
  }
  return { status: "exception", messageKey: "receiptLate", auditAction: "late_proof", needsReacquire: false };
}

export function planLabel(plan: DurationType, lang: CsLang) {
  if (lang === "en") {
    return { "3h": "3 hours", day: "1 day", week: "1 week", month: "1 month" }[plan];
  }
  return labels[plan];
}

export function testPriceSen(product: CSTestProduct, type: DurationType) {
  const value = {
    "3h": product.price3hSen,
    day: product.priceDaySen,
    week: product.priceWeekSen,
    month: product.priceMonthSen,
  }[type];
  return Number.isInteger(value) && value > 0 ? value : 0;
}

export function money(sen: number) {
  return `RM${(sen / 100).toFixed(2)}`;
}

export function normalizeBankRef(value: unknown): string {
  return String(value ?? "").trim().toUpperCase().replace(/\s+/g, " ").slice(0, 80);
}

export function mytStamp(date: Date) {
  return `${new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kuala_Lumpur",
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date)} MYT`;
}

export function orderRef(id: string) {
  return id.replace(/-/g, "").slice(0, 8).toUpperCase();
}

type DecodedImage = { data: Uint8Array<ArrayBuffer>; mime: string; sha256: string };

export function decodeReceiptImage(rawValue: unknown, maxBytes: number): DecodedImage | { error: string } {
  if (typeof rawValue !== "string" || !rawValue.trim()) return { error: "image missing" };
  let raw = rawValue.trim();
  let declared = "";
  if (raw.startsWith("data:")) {
    const comma = raw.indexOf(",");
    if (comma < 0) return { error: "bad data url" };
    const header = raw.slice(5, comma);
    if (!header.endsWith(";base64")) return { error: "base64 required" };
    declared = header.slice(0, -7);
    raw = raw.slice(comma + 1);
  }
  if (!declared.startsWith("image/") || !/^image\/(jpeg|jpg|png|webp)$/i.test(declared)) {
    return { error: "unsupported image type" };
  }
  raw = raw.replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(raw) || raw.length % 4 === 1) return { error: "bad base64" };
  const padded = raw.padEnd(Math.ceil(raw.length / 4) * 4, "=");
  const decoded = Buffer.from(padded, "base64");
  if (decoded.length === 0 || decoded.length > maxBytes) return { error: "image too large or empty" };

  let mime = "";
  if (decoded[0] === 0xff && decoded[1] === 0xd8 && decoded[2] === 0xff) mime = "image/jpeg";
  else if (decoded.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) mime = "image/png";
  else if (decoded.subarray(0, 4).toString("ascii") === "RIFF" && decoded.subarray(8, 12).toString("ascii") === "WEBP") mime = "image/webp";
  if (!mime) return { error: "not an image" };

  return {
    data: new Uint8Array(decoded),
    mime,
    sha256: createHash("sha256").update(decoded).digest("hex"),
  };
}

export function sha256Bytes(data: Uint8Array | Buffer | null | undefined) {
  if (!data) return "";
  return createHash("sha256").update(data).digest("hex");
}

const TEXT = {
  paused: { bm: "", en: "" },
  closed: {
    bm: "Tempahan online ditutup buat masa ini. Taip ADMIN kalau perlu bantuan.",
    en: "Online booking is closed for now. Send ADMIN if you need help.",
  },
  testOnly: {
    bm: "Ujian belum dibuka untuk nombor ini.",
    en: "Testing is not open for this number.",
  },
  plan: {
    bm: "Pelan belum disahkan. Pilih tempoh dulu ya.",
    en: "The plan is not confirmed yet. Choose a duration first.",
  },
  full: {
    bm: "Slot penuh sekarang untuk pelan ini.",
    en: "No slot is free for this plan right now.",
  },
  manual: {
    bm: "Sewaan aktif tak dapat dipadankan. Taip ADMIN untuk bantuan.",
    en: "The active rental could not be matched. Send ADMIN for help.",
  },
  reviewExists: {
    bm: "Resit sedang disemak admin. Tunggu keputusan dulu ya.",
    en: "A receipt is already under review. Please wait for the decision.",
  },
  approved: {
    bm: "Tempahan ini sudah diluluskan.",
    en: "This order is already approved.",
  },
  review: {
    bm: "Tempahan ini sedang disemak admin.",
    en: "This order is under admin review.",
  },
  exception: {
    bm: "Kes ini sedang disemak admin. Admin akan hubungi anda.",
    en: "Admin is checking this case and will contact you.",
  },
  cancelled: {
    bm: "Tempahan ini sudah dibatalkan.",
    en: "This order is cancelled.",
  },
  expired: {
    bm: "Tempahan ini sudah tamat. Taip ADMIN kalau sudah bayar.",
    en: "This order has expired. Send ADMIN if you already paid.",
  },
  rejected: {
    bm: "Resit ditolak. Hantar gambar resit yang lebih jelas atau taip ADMIN.",
    en: "The receipt was rejected. Send a clearer receipt image or ADMIN.",
  },
  cancelOk: {
    bm: "Tempahan dibatalkan. Tiada bayaran diperlukan.",
    en: "The booking is cancelled. No payment is needed.",
  },
  cancelReview: {
    bm: "Resit sedang disemak. Admin akan bantu kalau nak batal.",
    en: "A receipt is under review. Admin will help with cancellation.",
  },
  receiptOk: {
    bm: "Resit {ref} diterima. Admin sedang semak. Tak perlu bayar lagi.",
    en: "Receipt {ref} received. Admin is checking it. Do not pay again.",
  },
  receiptCorrection: {
    bm: "Resit pembetulan {ref} diterima. Admin sedang semak.",
    en: "Corrected receipt {ref} received. Admin is checking it.",
  },
  receiptLate: {
    bm: "Resit {ref} diterima lewat dan dihantar kepada admin untuk semakan khas. Jangan bayar lagi.",
    en: "Receipt {ref} arrived late and went to admin for special review. Do not pay again.",
  },
  receiptManual: {
    bm: "Resit {ref} diterima. Admin akan semak kes ini khas. Jangan bayar lagi.",
    en: "Receipt {ref} received. Admin will review this case specially. Do not pay again.",
  },
  receiptDuplicate: {
    bm: "Gambar yang sama sudah dihantar. Hantar gambar resit yang lebih jelas.",
    en: "The same image was already sent. Send a clearer receipt image.",
  },
  receiptBadImage: {
    bm: "Gambar resit tidak dapat dibaca. Hantar gambar penuh yang jelas.",
    en: "The receipt image could not be read. Send one clear, full image.",
  },
  receiptRejectedImage: {
    bm: "Resit ini sudah ditolak. Hantar gambar resit yang berbeza dan lebih jelas.",
    en: "This receipt was rejected. Send a different, clearer receipt image.",
  },
  remindOn: {
    bm: "Peringatan dihidupkan.",
    en: "Reminders are on.",
  },
  remindOff: {
    bm: "Peringatan dimatikan.",
    en: "Reminders are off.",
  },
  multiple: {
    bm: "Ada beberapa pesanan. Sila pilih rujukan.",
    en: "There are several orders. Choose a reference first.",
  },
  noOrders: {
    bm: "Tiada pesanan aktif sekarang.",
    en: "No active order right now.",
  },
  notFound: {
    bm: "Pesanan tidak dijumpai untuk chat ini.",
    en: "No order was found for this chat.",
  },
  legacy: {
    bm: "Cara lama sudah ditutup. Mulakan tempahan semasa atau taip ADMIN.",
    en: "The old method is closed. Start a current booking or send ADMIN.",
  },
  unknownAction: {
    bm: "Tindakan tidak dikenali.",
    en: "Unknown action.",
  },
  invalidImage: {
    bm: "Gambar resit tidak dapat dibaca. Hantar gambar penuh yang jelas.",
    en: "The receipt image could not be read. Send one clear, full image.",
  },
} as const;

export type CsTextKey = keyof typeof TEXT;

export function csText(key: CsTextKey, lang: CsLang, vars: Record<string, string> = {}) {
  let text: string = TEXT[key][lang];
  for (const [name, value] of Object.entries(vars)) text = text.replaceAll(`{${name}}`, value);
  return text;
}

export function quoteMessage(sen: number, lang: CsLang, extend = false) {
  const plan = planFor(sen);
  if (!plan) return "";
  const price = money(sen);
  if (lang === "en") {
    return `${extend ? "Extension" : "Price"} for ${planLabel(plan, lang)}: ${price}.`;
  }
  return `${extend ? "Sambungan" : "Harga untuk"} ${planLabel(plan, lang)}: ${price}.`;
}

export function reserveMessage(
  lang: CsLang,
  input: { sen: number; expiresAt: Date; extend: boolean; oldEnd?: Date | null; newEnd?: Date | null },
) {
  const plan = planFor(input.sen);
  const label = plan ? planLabel(plan, lang) : "";
  const pay = money(input.sen);
  const deadline = mytStamp(input.expiresAt);
  if (lang === "en") {
    if (input.extend && input.oldEnd && input.newEnd) {
      return `Extend ${label} until ${mytStamp(input.newEnd)}. Pay ${pay} before ${deadline}, then send the receipt image here.`;
    }
    return `Pay ${pay} before ${deadline}. Send the receipt image here after paying.`;
  }
  if (input.extend && input.oldEnd && input.newEnd) {
    return `Sambung ${label} hingga ${mytStamp(input.newEnd)}. Bayar ${pay} sebelum ${deadline}, lalu hantar gambar resit di sini.`;
  }
  return `Bayar ${pay} sebelum ${deadline}. Hantar gambar resit di sini ya.`;
}

export function statusMessage(lang: CsLang, order: { status: string; sen: number; expiresAt?: string | null }) {
  switch (order.status) {
    case "held": {
      const plan = planFor(order.sen);
      const label = plan ? planLabel(plan, lang) : "";
      const deadline = order.expiresAt ? mytStamp(new Date(order.expiresAt)) : "";
      if (!label || !deadline) return csText("review", lang);
      return lang === "en"
        ? `The ${label} slot is held until ${deadline}. Send the receipt after paying.`
        : `Slot ${label} ditahan sehingga ${deadline}. Hantar resit selepas bayar.`;
    }
    case "review":
      return csText("review", lang);
    case "approved":
      return csText("approved", lang);
    case "rejected":
      return csText("rejected", lang);
    case "exception":
      return csText("exception", lang);
    case "expired":
      return csText("expired", lang);
    case "cancelled":
      return csText("cancelled", lang);
    default:
      return "";
  }
}

export function isValidCustomerPhone(value: unknown) {
  const digits = String(value ?? "").replace(/\D/g, "");
  return digits.length >= 8 && digits.length <= 20 ? digits : "";
}

export function isUuid(value: unknown) {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

export function testPhoneAllowed(phone: string, rawList = process.env.CS_TEST_PHONES ?? "") {
  const allowed = rawList.split(",").map((item) => item.replace(/\D/g, "")).filter(Boolean);
  return allowed.includes(phone);
}
