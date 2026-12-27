import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (path: string) => readFileSync(`${root}${path}`, "utf8");

test("migration and runtime DDL declare the same CS tables and additive fields", () => {
  const migration = read("prisma/migrations/20261227_cs_orders.sql");
  const cs = read("lib/cs.ts");
  const required = ["CSChat", "CSTestProduct", "CSTestRental", "CSOrder", "CSAudit", "CSIssuedAccount", "CSRotationMapping", "CSAllowedPhone"];
  for (const table of required) {
    assert.match(migration, new RegExp(`CREATE TABLE IF NOT EXISTS "${table}"`), `migration ${table}`);
    assert.match(cs, new RegExp(`CREATE TABLE IF NOT EXISTS "${table}"`), `runtime ${table}`);
  }
  for (const field of ["bankRef", "verifiedSen", "reviewedBy", "reviewedAt", "deliveryStatus", "deliveryMessageId", "deliveredAt", "deliveryUpdatedAt", "deliveryError"]) {
    assert.match(migration, new RegExp(`"${field}"`), `migration field ${field}`);
    assert.match(cs, new RegExp(`"${field}"`), `runtime field ${field}`);
  }
  for (const index of ["CSOrder_one_open_lock_per_product", "CSOrder_receipt_unique", "CSOrder_bank_ref_unique", "CSOrder_message_unique", "CSIssuedAccount_order_unique", "CSRotationMapping"]) {
    assert.match(cs, new RegExp(index), `runtime ${index}`);
  }
  assert.doesNotMatch(migration, /\bDROP\s+(TABLE|COLUMN|INDEX)\b|\bTRUNCATE\b/i);
});

test("CS schema bootstrap is idempotent and named ensureCsTables", () => {
  const cs = read("lib/cs.ts");
  assert.match(cs, /export function ensureCsTables\(\): Promise<void>/);
  assert.match(cs, /csSchemaReady = bootstrapCsSchema\(\)\.catch/);
  assert.match(cs, /pg_advisory_xact_lock\(\$\{CS_SCHEMA_LOCK_KEY\}\)/);
  assert.match(cs, /CREATE TABLE IF NOT EXISTS "CSRotationMapping"/);
  assert.match(cs, /CREATE UNIQUE INDEX IF NOT EXISTS "CSOrder_one_open_lock_per_product"/);
});

test("receipt endpoint only dispatches actions and has no legacy direct insert", () => {
  const route = read("app/api/receipts/route.ts");
  assert.match(route, /handleReceiptAction\(body\)/);
  assert.doesNotMatch(route, /prisma\.receipt\.create|prisma\.receipt\.update/);
  const service = read("lib/cs-service.ts");
  const createBlock = service.match(/const receipt = await tx\.receipt\.create\(\{([\s\S]*?)\}\);/);
  assert.ok(createBlock, "receipt create block present");
  assert.doesNotMatch(createBlock[1], /accountEmail|accountPassword|accountName|accountNote/);
  assert.match(service, /reason: action \? "action" : "legacy"/);
  assert.match(service, /decodeReceiptImage\(body\.imageBase64, MAX_IMAGE_BYTES\)/);
});

test("legacy approval cannot bypass CS order binding or test isolation", () => {
  const plan = read("lib/receipt-plan.ts");
  assert.match(plan, /SELECT id, test FROM "CSOrder" WHERE "receiptId" = \$\{receipt\.id\}/);
  assert.match(plan, /if \(linked\[0\]\.test\)/);
  assert.match(plan, /if \(!order \|\| order\.id !== linked\[0\]\.id\)/);
  assert.match(plan, /await ensureCsTables\(\)/);
});

test("rotation uses mapping, issued hashes and delivered expired rentals only", () => {
  const route = read("app/api/bot/rotation/route.ts");
  assert.match(route, /CSRotationMapping/);
  assert.match(route, /CSIssuedAccount/);
  assert.match(route, /deliveryStatus"\]? = 'delivered'|deliveryStatus.*delivered/);
  assert.match(route, /accountFingerprintMatches/);
  assert.doesNotMatch(route, /JOIN "Receipt"/);
  assert.doesNotMatch(route, /r\."accountPassword"/);
});

test("allowed-phone route is bot guarded and only writes the test allowlist", () => {
  const route = read("app/api/bot/cs/allowed-phone/route.ts");
  assert.match(route, /botAuthorized\(request\)/);
  assert.match(route, /allowTestPhone\(prisma, phone\)/);
  assert.doesNotMatch(route, /CS_SALES_OPEN/);
  const cs = read("lib/cs.ts");
  assert.match(cs, /INSERT INTO "CSAllowedPhone"/);
  const service = read("lib/cs-service.ts");
  assert.match(service, /isTestPhoneAllowed\(prisma, phone\)/);
  assert.match(service, /if \(test && !\(await isTestPhoneAllowed/);
});
