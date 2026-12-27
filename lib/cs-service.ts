import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import {
  CS_HOLD_MS,
  CS_MONTH_MIN_SEN,
  activeTestRental,
  audit,
  createOrder,
  csText,
  decodeReceiptImage,
  ensureChat,
  ensureCsTables,
  expireHolds,
  getOrder,
  getOrderByMessage,
  isTestPhoneAllowed,
  isUuid,
  isValidCustomerPhone,
  lockCS,
  lockProduct,
  matchTestReceipt,
  normalizeLang,
  openReviewOrder,
  orderRef,
  planFor,
  planSubmitTransition,
  quoteMessage,
  recentChatOrders,
  reserveMessage,
  setChat,
  sha256Bytes,
  statusMessage,
  withCsTransaction,
  type CSChat,
  type CSOrder,
  type CSTestRental,
  type CsLang,
} from "@/lib/cs";
import { activeRental, matchReceipt } from "@/lib/receipt-plan";
import { newReceiptToken } from "@/lib/receipts";
import { priceForProduct, type DurationType } from "@/lib/rental";

const ACTIONS = new Set(["quote", "reserve", "cancel", "status", "admin", "remind", "submit"]);
const MAX_IMAGE_BYTES = 3_000_000;

type ActionBody = Record<string, unknown>;
type ActionResult = { status?: number; body: Record<string, unknown> };

function clean(value: unknown, max: number) {
  return String(value ?? "").trim().slice(0, max);
}

function parseSen(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const sen = Number(value);
  return Number.isInteger(sen) && sen > 0 && sen < 1_000_000 ? sen : null;
}

function iso(value: Date | null | undefined) {
  return value ? value.toISOString() : null;
}

type RentalLive = NonNullable<Awaited<ReturnType<typeof activeRental>>>;
type Found = {
  productId: number;
  sen: number;
  endAt: Date;
  durationType: DurationType;
  rental?: { id: number; endAt: Date };
};

function liveFound(match: Awaited<ReturnType<typeof matchReceipt>>, sen: number): Found | null {
  if (!("product" in match) || !match.product) return null;
  const found: Found = {
    productId: match.product.id,
    sen,
    endAt: match.endAt,
    durationType: match.durationType,
  };
  if ("rental" in match && match.rental) {
    found.rental = { id: match.rental.id, endAt: match.rental.endAt };
  }
  return found;
}

async function liveMatchOnce(
  tx: Prisma.TransactionClient,
  customerPhone: string,
  rentalId: number | null,
  sen: number,
): Promise<Found | null> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const matched = await matchReceipt(
      { quotedSen: sen, amount: "", customerPhone, rentalId },
      tx,
    );
    const found = liveFound(matched, sen);
    if (!found) return null;
    if (!(await lockProduct(tx, found.productId))) return null;
    const again = await matchReceipt(
      { quotedSen: sen, amount: "", customerPhone, rentalId },
      tx,
    );
    const stable = liveFound(again, sen);
    if (!stable) return null;
    if (stable.productId === found.productId) return stable;
  }
  return null;
}

async function findLive(
  tx: Prisma.TransactionClient,
  input: { sen: number | null; customerPhone: string; rental: RentalLive | null },
): Promise<{ found?: Found; error?: "manual" | "unavailable" }> {
  if (input.rental) {
    const rental = input.rental;
    const sen = input.sen ?? Math.round(priceForProduct(rental.product, "month") * 100);
    if (!Number.isInteger(sen) || sen <= 0) return { error: "unavailable" };
    if (!(await lockProduct(tx, rental.product.id))) return { error: "unavailable" };
    const found = await liveMatchOnce(tx, input.customerPhone, rental.id, sen);
    return found ? { found } : { error: "unavailable" };
  }
  if (input.sen != null) {
    const found = await liveMatchOnce(tx, input.customerPhone, null, input.sen);
    return found ? { found } : { error: "unavailable" };
  }
  const rows = await tx.product.findMany({
    where: { user: { username: "owner" }, isRentable: true, quantity: { gt: 0 }, rentalPriceMonth: { not: null } },
    select: { rentalPriceMonth: true },
  });
  const prices = [...new Set(rows
    .map((row) => Math.round(Number(row.rentalPriceMonth) * 100))
    .filter((value) => Number.isInteger(value) && value >= CS_MONTH_MIN_SEN))]
    .sort((a, b) => a - b);
  for (const price of prices) {
    const found = await liveMatchOnce(tx, input.customerPhone, null, price);
    if (found) return { found };
  }
  return { error: "unavailable" };
}

async function findTest(
  tx: Prisma.TransactionClient,
  input: {
    sen: number | null;
    customerPhone: string;
    chatId: string;
    rentalId?: number | null;
    extend: boolean;
    ignoreOrderId?: string;
    pinnedProductId?: number;
  },
): Promise<{ found?: Found; error?: "manual" | "unavailable" }> {
  const matched = await matchTestReceipt(tx, {
    sen: input.sen ?? undefined,
    monthAuto: input.sen == null,
    customerPhone: input.customerPhone,
    chatId: input.chatId,
    rentalId: input.rentalId ?? undefined,
    extend: input.extend,
    ignoreOrderId: input.ignoreOrderId,
    pinnedProductId: input.pinnedProductId,
  });
  if (!("product" in matched) || !matched.product) return { error: "unavailable" };
  const sen = input.sen ?? matched.product.priceMonthSen;
  const found: Found = {
    productId: matched.product.id,
    sen,
    endAt: matched.endAt,
    durationType: matched.durationType,
  };
  if ("rental" in matched && matched.rental) {
    found.rental = { id: matched.rental.id, endAt: matched.rental.endAt };
  }
  return { found };
}

function baseOrder(order: CSOrder) {
  return {
    orderId: order.id,
    status: order.status,
    test: order.test,
    sen: order.sen,
    extend: order.extend,
    rentalId: order.rentalId,
    expiresAt: iso(order.expiresAt),
    oldEnd: iso(order.oldEnd),
    newEnd: iso(order.newEnd),
    receiptId: order.receiptId,
  };
}

function orderSummary(order: CSOrder) {
  return {
    ...baseOrder(order),
    createdAt: iso(order.createdAt),
  };
}

function pausedResponse(chat: CSChat) {
  if (!chat.paused) return null;
  return { ok: false, reason: "paused", paused: true, requested: chat.requested };
}

function reasonMessage(reason: "full" | "manual" | "plan", lang: CsLang) {
  if (reason === "full") return csText("full", lang);
  if (reason === "manual") return csText("manual", lang);
  return csText("plan", lang);
}

async function doQuote(
  tx: Prisma.TransactionClient,
  input: {
    body: ActionBody;
    phone: string;
    chatId: string;
    chat: CSChat;
    test: boolean;
    now: Date;
  },
): Promise<Record<string, unknown>> {
  const { body, phone, chatId, chat, test, now } = input;
  const lang = chat.lang;
  const paused = pausedResponse(chat);
  if (paused) return paused;
  const month = body.month === true;
  const extend = body.extend === true;
  const parsed = parseSen(body.sen);
  let wanted: number | null;
  if (month) {
    wanted = parsed != null && parsed >= CS_MONTH_MIN_SEN ? parsed : null;
  } else {
    if (parsed == null || !planFor(parsed)) {
      return { ok: false, reason: "plan", message: reasonMessage("plan", lang) };
    }
    wanted = parsed;
  }
  const rentalId = typeof body.rentalId === "number" && Number.isSafeInteger(body.rentalId) ? body.rentalId : undefined;

  let liveRental: RentalLive | null = null;
  let testRental: CSTestRental | null = null;
  if (extend) {
    if (test) testRental = await activeTestRental(tx, phone, chatId, rentalId, now);
    else liveRental = await activeRental(phone, rentalId, tx);
    if (!testRental && !liveRental) {
      return { ok: false, reason: "manual", message: reasonMessage("manual", lang) };
    }
  }

  const result = test
    ? await findTest(tx, { sen: wanted, customerPhone: phone, chatId, rentalId: testRental?.id, extend })
    : await findLive(tx, { sen: wanted, customerPhone: phone, rental: liveRental });
  if (!result.found) {
    const reason = extend ? "manual" : "full";
    return { ok: false, reason, message: reasonMessage(reason, lang) };
  }
  const found = result.found;
  return {
    ok: true,
    sen: found.sen,
    rentalId: extend ? liveRental?.id ?? testRental?.id : undefined,
    message: quoteMessage(found.sen, lang, extend),
  };
}

function existingReserve(order: CSOrder, lang: CsLang, now: Date) {
  const summary = baseOrder(order);
  let message: string;
  if (order.status === "held" && order.expiresAt && order.expiresAt.getTime() > now.getTime()) {
    message = reserveMessage(lang, {
      sen: order.sen,
      expiresAt: order.expiresAt,
      extend: order.extend,
      oldEnd: order.oldEnd,
      newEnd: order.newEnd,
    });
  } else {
    message = statusMessage(lang, { status: order.status, sen: order.sen, expiresAt: summary.expiresAt });
  }
  return { ok: true, ...summary, message };
}

async function doReserve(
  tx: Prisma.TransactionClient,
  input: {
    body: ActionBody;
    phone: string;
    chatId: string;
    chat: CSChat;
    test: boolean;
    messageId: string;
    now: Date;
  },
): Promise<Record<string, unknown>> {
  const { body, phone, chatId, chat, test, messageId, now } = input;
  const lang = chat.lang;
  const paused = pausedResponse(chat);
  if (paused) return paused;

  if (messageId) {
    const existing = await getOrderByMessage(tx, test, chatId, messageId);
    if (existing) return existingReserve(existing, lang, now);
  }

  const review = await openReviewOrder(tx, test, chatId);
  if (review) {
    return {
      ok: false,
      reason: "review",
      orderId: review.id,
      status: "review",
      message: csText("reviewExists", lang),
    };
  }

  const superseded = await tx.$queryRaw<{ id: string }[]>`
    UPDATE "CSOrder" SET status = 'cancelled', reason = 'superseded', "updatedAt" = ${now}
    WHERE test = ${test} AND "chatId" = ${chatId} AND "customerPhone" = ${phone} AND status = 'held'
    RETURNING id`;
  for (const row of superseded) {
    await audit(tx, { orderId: row.id, actor: "system", action: "superseded", reason: "new_reserve", now });
  }

  const month = body.month === true;
  const extend = body.extend === true;
  const parsed = parseSen(body.sen);
  let wanted: number | null;
  if (month) {
    wanted = parsed != null && parsed >= CS_MONTH_MIN_SEN ? parsed : null;
  } else {
    if (parsed == null || !planFor(parsed)) {
      return { ok: false, reason: "plan", message: reasonMessage("plan", lang) };
    }
    wanted = parsed;
  }
  const rentalId = typeof body.rentalId === "number" && Number.isSafeInteger(body.rentalId) ? body.rentalId : undefined;

  let liveRental: RentalLive | null = null;
  let testRental: CSTestRental | null = null;
  if (extend) {
    if (test) testRental = await activeTestRental(tx, phone, chatId, rentalId, now);
    else liveRental = await activeRental(phone, rentalId, tx);
    if (!testRental && !liveRental) {
      return { ok: false, reason: "manual", message: reasonMessage("manual", lang) };
    }
  }

  const result = test
    ? await findTest(tx, { sen: wanted, customerPhone: phone, chatId, rentalId: testRental?.id, extend })
    : await findLive(tx, { sen: wanted, customerPhone: phone, rental: liveRental });
  if (!result.found) {
    const reason = extend ? "manual" : "full";
    return { ok: false, reason, message: reasonMessage(reason, lang) };
  }
  const found = result.found;
  const rental = liveRental ?? testRental;
  const oldEnd = extend ? rental?.endAt ?? found.rental?.endAt ?? null : null;
  const expiresAt = new Date(now.getTime() + CS_HOLD_MS);
  const order = await createOrder(tx, {
    test,
    customerPhone: phone,
    chatId,
    lang,
    sen: found.sen,
    productId: found.productId,
    rentalId: extend ? rental?.id ?? found.rental?.id ?? null : null,
    extend,
    oldEnd,
    newEnd: found.endAt,
    expiresAt,
    messageId,
    now,
  });
  const short = orderRef(order.id);
  await audit(tx, { orderId: order.id, actor: "customer", action: "reserve", reason: `ref:${short}`, now });
  return {
    ok: true,
    ...baseOrder(order),
    message: reserveMessage(lang, {
      sen: order.sen,
      expiresAt,
      extend,
      oldEnd,
      newEnd: found.endAt,
    }),
  };
}

async function cancelOne(
  tx: Prisma.TransactionClient,
  order: CSOrder,
  lang: CsLang,
  now: Date,
): Promise<Record<string, unknown>> {
  if (order.status === "held") {
    const rows = await tx.$queryRaw<CSOrder[]>`
      UPDATE "CSOrder" SET status = 'cancelled', reason = 'customer_cancel', "updatedAt" = ${now}
      WHERE id = ${order.id} AND status = 'held' RETURNING *`;
    const updated = rows[0];
    if (updated) await audit(tx, { orderId: order.id, actor: "customer", action: "cancel", reason: "customer", now });
    return {
      ok: true,
      ...baseOrder(updated ?? order),
      status: "cancelled",
      message: csText("cancelOk", lang),
    };
  }
  if (order.status === "review") {
    return { ok: false, reason: "review", ...baseOrder(order), message: csText("cancelReview", lang) };
  }
  if (order.status === "exception") {
    return { ok: false, reason: "exception", ...baseOrder(order), message: csText("exception", lang) };
  }
  if (order.status === "approved") {
    return { ok: false, reason: "approved", ...baseOrder(order), message: csText("approved", lang) };
  }
  return {
    ok: true,
    ...baseOrder(order),
    message: statusMessage(lang, { status: order.status, sen: order.sen, expiresAt: iso(order.expiresAt) }),
  };
}

async function doCancel(
  tx: Prisma.TransactionClient,
  input: { body: ActionBody; phone: string; chatId: string; chat: CSChat; test: boolean; now: Date },
): Promise<Record<string, unknown>> {
  const { body, phone, chatId, chat, test, now } = input;
  const lang = chat.lang;
  const orderId = typeof body.orderId === "string" ? body.orderId : "";
  if (orderId) {
    if (!isUuid(orderId)) return { ok: false, reason: "not_found", message: csText("notFound", lang) };
    const order = await getOrder(tx, orderId, true);
    if (!order || order.test !== test || order.chatId !== chatId || order.customerPhone !== phone) {
      return { ok: false, reason: "not_found", message: csText("notFound", lang) };
    }
    return { ...(await cancelOne(tx, order, lang, now)), paused: chat.paused };
  }
  const held = await tx.$queryRaw<CSOrder[]>`
    SELECT * FROM "CSOrder"
    WHERE test = ${test} AND "chatId" = ${chatId} AND "customerPhone" = ${phone} AND status = 'held'
    ORDER BY "createdAt" DESC`;
  if (held.length > 0) {
    const results = [];
    for (const order of held) results.push(await cancelOne(tx, order, lang, now));
    return { ...results[0], cancelled: results.length, paused: chat.paused };
  }
  const recent = await recentChatOrders(tx, test, chatId, phone, 3);
  const latest = recent[0];
  if (!latest) return { ok: true, reason: "none", message: csText("noOrders", lang), paused: chat.paused };
  return { ...(await cancelOne(tx, latest, lang, now)), paused: chat.paused };
}

async function doStatus(
  tx: Prisma.TransactionClient,
  input: { body: ActionBody; phone: string; chatId: string; chat: CSChat; test: boolean },
): Promise<Record<string, unknown>> {
  const { body, phone, chatId, chat, test } = input;
  const lang = chat.lang;
  const orderId = typeof body.orderId === "string" ? body.orderId : "";
  let rows: CSOrder[];
  let single = false;
  if (orderId) {
    if (!isUuid(orderId)) return { ok: false, reason: "not_found", message: csText("notFound", lang), paused: chat.paused };
    const order = await getOrder(tx, orderId);
    if (!order || order.test !== test || order.chatId !== chatId || order.customerPhone !== phone) {
      return { ok: false, reason: "not_found", message: csText("notFound", lang), paused: chat.paused };
    }
    rows = [order];
    single = true;
  } else {
    const recent = await recentChatOrders(tx, test, chatId, phone, 6);
    if (recent.length > 1) {
      const open = recent.filter((order) => order.status !== "expired" && order.status !== "cancelled");
      rows = open.length > 0 ? open : [recent[0]];
    } else {
      rows = recent;
    }
  }
  if (rows.length === 0) {
    return { ok: true, orders: [], message: csText("noOrders", lang), paused: chat.paused, requested: chat.requested, remind: chat.remind };
  }
  const orders = rows.map(orderSummary);
  const message = rows.length > 1
    ? csText("multiple", lang)
    : statusMessage(lang, { status: rows[0].status, sen: rows[0].sen, expiresAt: orders[0].expiresAt as string | null });
  const payload: Record<string, unknown> = {
    ok: true,
    orders,
    message,
    paused: chat.paused,
    requested: chat.requested,
    remind: chat.remind,
  };
  if (single || rows.length === 1) Object.assign(payload, baseOrder(rows[0]));
  return payload;
}

async function doAdmin(
  tx: Prisma.TransactionClient,
  input: { body: ActionBody; chatId: string; chat: CSChat; test: boolean; now: Date },
): Promise<Record<string, unknown>> {
  const { body, chatId, chat, test, now } = input;
  let mode = clean(body.mode ?? body.admin, 20).toLowerCase();
  if (!mode && typeof body.paused === "boolean") mode = body.paused ? "takeover" : "done";
  let next: CSChat | null;
  let action = "";
  if (mode === "takeover") {
    next = await setChat(tx, test, chatId, { paused: true, requested: false }, now);
    action = "admin_takeover";
  } else if (mode === "done") {
    next = await setChat(tx, test, chatId, { paused: false, requested: false }, now);
    action = "admin_done";
  } else if (mode === "request") {
    next = await setChat(tx, test, chatId, { requested: true }, now);
    action = "admin_request";
  } else if (!mode) {
    return { ok: true, paused: chat.paused, requested: chat.requested, remind: chat.remind };
  } else {
    return { ok: false, reason: "mode" };
  }
  if (next && action) await audit(tx, { actor: "admin", action, reason: chatId, now });
  return {
    ok: true,
    paused: next?.paused ?? chat.paused,
    requested: next?.requested ?? chat.requested,
    remind: next?.remind ?? chat.remind,
  };
}

async function doRemind(
  tx: Prisma.TransactionClient,
  input: { body: ActionBody; chatId: string; chat: CSChat; test: boolean; now: Date },
): Promise<Record<string, unknown>> {
  const { body, chatId, chat, test, now } = input;
  const requested = typeof body.enabled === "boolean" ? body.enabled : body.remind;
  if (typeof requested !== "boolean") {
    return { ok: true, enabled: chat.remind, remind: chat.remind };
  }
  const next = await setChat(tx, test, chatId, { remind: requested }, now);
  await audit(tx, { actor: "customer", action: requested ? "remind_on" : "remind_off", now });
  return {
    ok: true,
    enabled: next?.remind ?? requested,
    remind: next?.remind ?? requested,
    message: csText(requested ? "remindOn" : "remindOff", chat.lang),
  };
}

type PriorReceipt = {
  id: number;
  token: string;
  status: string;
  imageData: Uint8Array | Buffer | null;
};

async function doSubmit(
  tx: Prisma.TransactionClient,
  input: {
    body: ActionBody;
    phone: string;
    chatId: string;
    chat: CSChat;
    test: boolean;
    now: Date;
    image: { data: Uint8Array<ArrayBuffer>; mime: string; sha256: string };
  },
): Promise<Record<string, unknown>> {
  const { body, phone, chatId, chat, test, now, image } = input;
  const lang = chat.lang;
  const orderId = typeof body.orderId === "string" ? body.orderId : "";
  if (!isUuid(orderId)) return { ok: false, reason: "order", message: csText("notFound", lang) };
  const order = await getOrder(tx, orderId, true);
  if (!order || order.test !== test || order.chatId !== chatId || order.customerPhone !== phone) {
    return { ok: false, reason: "not_found", message: csText("notFound", lang) };
  }

  if (order.status === "approved") {
    return {
      ok: true,
      reason: "already_approved",
      ...baseOrder(order),
      message: csText("approved", lang),
    };
  }

  let prior: PriorReceipt | null = null;
  if (order.receiptId) {
    const rows = await tx.$queryRaw<PriorReceipt[]>`
      SELECT id, token, status, "imageData" FROM "Receipt" WHERE id = ${order.receiptId} LIMIT 1`;
    prior = rows[0] ?? null;
  }
  const ref = orderRef(order.id);
  if (prior) {
    const same = sha256Bytes(prior.imageData) === image.sha256;
    if (same) {
      if (order.status === "rejected") {
        return {
          ok: false,
          reason: "duplicate",
          message: csText("receiptRejectedImage", lang),
          ...baseOrder(order),
          id: prior.id,
          token: prior.token,
        };
      }
      if (order.status === "review") {
        return {
          ok: false,
          reason: "duplicate",
          message: csText("receiptDuplicate", lang),
          ...baseOrder(order),
          id: prior.id,
          token: prior.token,
        };
      }
      return {
        ok: true,
        reason: "duplicate",
        message: order.status === "exception"
          ? csText("receiptManual", lang, { ref })
          : csText("receiptDuplicate", lang),
        ...baseOrder(order),
        id: prior.id,
        token: prior.token,
      };
    }
    if (prior.status === "approved") {
      return {
        ok: true,
        reason: "already_approved",
        ...baseOrder(order),
        message: csText("approved", lang),
      };
    }
  }

  const heldActive = order.status === "held" && !!order.expiresAt && order.expiresAt.getTime() > now.getTime();
  const plan = planSubmitTransition(order.status, heldActive);
  let nextStatus: CSOrder["status"] = plan.status;
  let nextNewEnd = order.newEnd;
  let nextReason = order.reason;
  const messageKey = plan.messageKey;
  let outgoingKey: typeof messageKey = messageKey;
  let auditAction = plan.auditAction;

  if (plan.needsReacquire) {
    let found: Found | null = null;
    if (test) {
      const result = await findTest(tx, {
        sen: order.sen,
        customerPhone: order.customerPhone,
        chatId: order.chatId,
        rentalId: order.rentalId,
        extend: order.extend,
        ignoreOrderId: order.id,
        pinnedProductId: order.productId,
      });
      found = result.found ?? null;
    } else if (order.rentalId != null || order.extend) {
      if (order.rentalId != null && (await lockProduct(tx, order.productId))) {
        const match = await matchReceipt(
          { id: prior?.id, quotedSen: order.sen, amount: "", rentalId: order.rentalId, customerPhone: order.customerPhone },
          tx,
          { id: order.id, test: false, productId: order.productId, rentalId: order.rentalId },
        );
        found = liveFound(match, order.sen);
      }
    } else if (await lockProduct(tx, order.productId)) {
      const match = await matchReceipt(
        { id: prior?.id, quotedSen: order.sen, amount: "", rentalId: null, customerPhone: order.customerPhone },
        tx,
        { id: order.id, test: false, productId: order.productId, rentalId: order.rentalId },
      );
      found = liveFound(match, order.sen);
    }
    if (found) {
      nextStatus = "review";
      nextNewEnd = found.endAt;
      nextReason = "";
      auditAction = "resubmit_reacquired";
    } else {
      nextStatus = "exception";
      nextReason = "stock_unavailable_on_resubmit";
      outgoingKey = "receiptManual";
      auditAction = "resubmit_exception";
    }
  } else if (nextStatus === "review") {
    nextReason = "";
  } else if (order.status === "exception") {
    nextReason = "proof_updated";
  } else if (order.status === "held" || order.status === "expired" || order.status === "cancelled") {
    nextReason = "late_proof";
  } else {
    nextReason = "manual_proof";
  }

  if (prior && prior.status === "pending") {
    const changed = await tx.receipt.updateMany({
      where: { id: prior.id, status: "pending" },
      data: { status: "superseded", note: "Diganti resit pembetulan." },
    });
    if (changed.count !== 1) {
      return {
        ok: false,
        reason: "reviewed",
        ...baseOrder(order),
        message: csText("review", lang),
      };
    }
  }

  const receipt = await tx.receipt.create({
    data: {
      token: newReceiptToken(),
      rentalId: !test && order.extend ? order.rentalId : null,
      customerName: clean(body.customerName, 120),
      customerPhone: order.customerPhone,
      chatId: order.chatId,
      quotedSen: order.sen,
      amount: clean(body.amount, 40),
      message: clean(body.message, 1000),
      imageData: image.data,
      imageMime: image.mime,
    },
    select: { id: true, token: true },
  });

  const updatedRows = await tx.$queryRaw<CSOrder[]>`
    UPDATE "CSOrder" SET
      status = ${nextStatus},
      "expiresAt" = NULL,
      "receiptId" = ${receipt.id},
      "newEnd" = ${nextNewEnd},
      reason = ${nextReason},
      "updatedAt" = ${now}
    WHERE id = ${order.id}
    RETURNING *`;
  const updated = updatedRows[0] ?? order;
  await audit(tx, {
    orderId: order.id,
    receiptId: receipt.id,
    actor: "customer",
    action: auditAction,
    reason: nextReason,
    now,
  });

  return {
    ok: true,
    id: receipt.id,
    token: receipt.token,
    ...baseOrder(updated),
    receiptToken: receipt.token,
    message: csText(outgoingKey, lang, { ref }),
  };
}

export async function handleReceiptAction(body: ActionBody): Promise<ActionResult> {
  const action = clean(body.action, 30);
  const lang = normalizeLang(body.lang);
  const phone = isValidCustomerPhone(body.customerPhone);
  const chatId = clean(body.chatId, 120);
  if (!action || !ACTIONS.has(action)) {
    return {
      status: action ? 400 : 200,
      body: {
        ok: false,
        reason: action ? "action" : "legacy",
        message: csText(action ? "unknownAction" : "legacy", lang),
      },
    };
  }
  if (!phone) {
    return { status: 400, body: { ok: false, reason: "phone", message: csText("plan", lang) } };
  }
  if (!chatId) {
    return { status: 400, body: { ok: false, reason: "chat", message: csText("manual", lang) } };
  }
  const test = body.test === true;
  if (!test && (action === "quote" || action === "reserve") && process.env.CS_SALES_OPEN === "false") {
    return { status: 200, body: { ok: false, reason: "closed", message: csText("closed", lang) } };
  }
  if (body.rentalId != null && (!Number.isSafeInteger(Number(body.rentalId)) || Number(body.rentalId) <= 0)) {
    return { status: 400, body: { ok: false, reason: "rental", message: csText("manual", lang) } };
  }

  let image: { data: Uint8Array<ArrayBuffer>; mime: string; sha256: string } | null = null;
  if (action === "submit") {
    const decoded = decodeReceiptImage(body.imageBase64, MAX_IMAGE_BYTES);
    if ("error" in decoded) {
      return { status: 200, body: { ok: false, reason: "image", message: csText("invalidImage", lang) } };
    }
    image = decoded;
  }

  const messageId = clean(body.messageId, 120);
  try {
    await ensureCsTables();
    if (test && !(await isTestPhoneAllowed(prisma, phone))) {
      return { status: 200, body: { ok: false, reason: "test_only", message: csText("testOnly", lang) } };
    }
    const payload = await withCsTransaction(async (tx) => {
      await lockCS(tx);
      const now = new Date();
      await expireHolds(tx, now);
      const chat = await ensureChat(tx, test, chatId, phone, typeof body.lang === "string" ? body.lang : null, now);
      switch (action) {
        case "quote":
          return doQuote(tx, { body, phone, chatId, chat, test, now });
        case "reserve":
          return doReserve(tx, { body, phone, chatId, chat, test, messageId, now });
        case "cancel":
          return doCancel(tx, { body, phone, chatId, chat, test, now });
        case "status":
          return doStatus(tx, { body, phone, chatId, chat, test });
        case "admin":
          return doAdmin(tx, { body, chatId, chat, test, now });
        case "remind":
          return doRemind(tx, { body, chatId, chat, test, now });
        case "submit":
          if (!image) return { ok: false, reason: "image" };
          return doSubmit(tx, { body, phone, chatId, chat, test, now, image });
        default:
          return { ok: false, reason: "action" };
      }
    });
    return { status: 200, body: payload };
  } catch (error) {
    console.error("receipt action failed", error instanceof Error ? error.message : error);
    return { status: 500, body: { ok: false, reason: "database", error: "database unavailable" } };
  }
}
