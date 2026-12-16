import assert from "node:assert/strict";
import test from "node:test";
import { handleComplianceWebhook } from "../app/compliance.server.js";
import { createPriceCheckService } from "../app/price-check.service.server.js";

const shop = "test-shop-a.myshopify.com";
const other = "test-shop-b.myshopify.com";
const request = new Request("https://app.example/webhooks/compliance", { method: "POST" });
function fixture(topic, options = {}) {
  const calls = [];
  const db = {
    priceComparison: { deleteMany: (args) => ({ table: "comparisons", args }) },
    session: { deleteMany: (args) => ({ table: "sessions", args }) },
    $transaction: async (ops) => {
      if (options.fail) throw new Error("DB unavailable");
      calls.push(...ops);
    },
  };
  const authenticate = { webhook: async () => {
    if (options.reject) throw new Response(null, { status: 401 });
    return { topic, shop: options.shop ?? shop, payload: { shop_domain: options.domain ?? shop }, session: undefined };
  }};
  const run = (req = request) => handleComplianceWebhook({
    request: req, db, authenticate, clearShopSnapshots: (tenant) => calls.push({ clear: tenant }),
  });
  return { run, calls };
}

test("invalid webhook authentication stops all mutations", async () => {
  const { run, calls } = fixture("SHOP_REDACT", { reject: true });
  await assert.rejects(run, (error) => error.status === 401);
  assert.deepEqual(calls, []);
});

test("customer requests are acknowledged without storage or customer-data access", async () => {
  for (const topic of ["CUSTOMERS_DATA_REQUEST", "CUSTOMERS_REDACT"]) {
    const { run, calls } = fixture(topic);
    assert.equal((await run()).status, 200);
    assert.deepEqual(calls, []);
  }
});

test("shop redaction deletes only authenticated shop, including after uninstall", async () => {
  const { run, calls } = fixture("SHOP_REDACT");
  const expected = [
    { table: "comparisons", args: { where: { shop } } },
    { table: "sessions", args: { where: { shop } } },
    { clear: shop },
  ];
  assert.equal((await run()).status, 200);
  assert.equal((await run()).status, 200);
  assert.deepEqual(calls, [...expected, ...expected]);
});

test("shop mismatch, invalid shop, unknown topic and wrong method do not delete", async () => {
  for (const [topic, options, status] of [
    ["SHOP_REDACT", { domain: other }, 400],
    ["SHOP_REDACT", { shop: "", domain: "" }, 400],
    ["APP_UNINSTALLED", {}, 404],
  ]) {
    const { run, calls } = fixture(topic, options);
    assert.equal((await run()).status, status);
    assert.deepEqual(calls, []);
  }
  const { run, calls } = fixture("SHOP_REDACT");
  assert.equal((await run(new Request(request.url))).status, 405);
  assert.deepEqual(calls, []);
});

test("failed database transaction does not acknowledge successful redaction", async () => {
  const { run, calls } = fixture("SHOP_REDACT", { fail: true });
  await assert.rejects(run, /DB unavailable/);
  assert.deepEqual(calls, []);
});

test("redaction evicts only the requested shop's cached prices", async () => {
  let time = 10000;
  let checks = 0;
  const check = createPriceCheckService({
    now: () => time,
    extract: async () => ({ price: ++checks }),
    selectSource: () => null,
  });
  const url = "https://retailer.example/products/tent";
  await check(shop, url);
  time += 5001;
  await check(other, url);
  time += 5001;
  check.clearShop(shop);
  assert.equal((await check(other, url)).cached, true);
  assert.equal((await check(shop, url)).cached, false);
  assert.equal(checks, 3);
});

test("an in-flight check cannot repopulate redacted shop's cache", async () => {
  let time = 10000;
  let complete;
  const check = createPriceCheckService({
    now: () => time,
    extract: () => new Promise((resolve) => { complete = resolve; }),
    selectSource: () => null,
  });
  const url = "https://retailer.example/products/tent";
  const pending = check(shop, url);
  check.clearShop(shop);
  complete({ price: 10 });
  await pending;
  time += 5001;
  const next = check(shop, url);
  complete({ price: 11 });
  assert.equal((await next).cached, false);
});
