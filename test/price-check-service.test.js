import assert from "node:assert/strict";
import test from "node:test";
import { createPriceCheckService } from "../app/price-check.service.server.js";
import { extractCompetitorPrice, createHostCooldown, PriceExtractionError } from "../app/competitor-price.server.js";

const url = "https://example.com/products/chair?variant=1";
const sample = { price: 310, currency: "AUD", availability: "in_stock", fetchedAt: "2026-12-16T03:00:00Z" };
const setup = (overrides = {}) => {
  let clock = 0, requests = 0;
  const check = createPriceCheckService({
    now: () => clock,
    extract: async () => ({ ...sample, price: 310 + requests++ }),
    ...overrides,
  });
  return { check, tick: (ms) => { clock += ms; }, calls: () => requests };
};

test("same shop and normalized URL reuses a snapshot for 30 minutes and preserves fetched time", async () => {
  const { check, tick, calls } = setup();
  assert.equal((await check("a", url)).cached, false);
  const cached = await check("a", url + "#image");
  assert.equal(cached.cached, true);
  assert.equal(cached.price, 310);
  assert.equal(cached.fetchedAt, sample.fetchedAt);
  tick(30 * 60_000 - 1);
  assert.equal((await check("a", url)).cached, true);
  tick(1);
  assert.equal((await check("a", url)).price, 311);
  assert.equal(calls(), 2);
});

test("per-retailer gap applies across shops and www aliases; other hosts can check immediately", async () => {
  const { check, tick, calls } = setup();
  await check("a", url);
  await assert.rejects(() => check("b", url.replace("example.com", "www.example.com")), { code: "CHECK_PACED" });
  assert.equal(calls(), 1);
  await check("b", "https://another.example/products/item");
  tick(5_000);
  const result = await check("b", url);
  assert.equal(result.cached, false);
  assert.equal(result.price, 312);
  assert.equal(calls(), 3);
});

test("variant keys and market queries are not collapsed", async () => {
  const { check, tick, calls } = setup();
  await check("a", url);
  tick(5_000);
  await check("a", url.replace("variant=1","variant=2"));
  tick(5_000);
  await check("a", url + "&market=AU");
  assert.equal(calls(), 3);
});

test("in-flight retailer checks are not duplicated, even after five seconds", async () => {
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  const { check, tick } = setup({ extract: () => pending });
  const first = check("a", url);
  tick(10_000);
  await assert.rejects(() => check("b", url), { code: "CHECK_PACED" });
  finish(sample);
  await first;
  await assert.rejects(() => check("b", url), { code: "CHECK_PACED" });
  tick(5_000);
  assert.equal((await check("b", url)).cached, false);
});

test("failed checks are not cached and never automatically retried", async () => {
  let attempts = 0;
  const { check, tick } = setup({
    extract: async () => { attempts++; throw new PriceExtractionError("RATE_LIMITED", "blocked"); },
  });
  await assert.rejects(() => check("a", url), { code: "RATE_LIMITED" });
  await assert.rejects(() => check("a", url), { code: "CHECK_PACED" });
  assert.equal(attempts, 1);
  tick(5_000);
  await assert.rejects(() => check("a", url), { code: "RATE_LIMITED" });
  assert.equal(attempts, 2);
});

test("bounded snapshots evict older keys without fetching on cache hit", async () => {
  const { check, tick, calls } = setup({ maxEntries: 2 });
  for (const i of [1, 2, 3]) {
    await check("a", url.replace("variant=1", "variant=" + i));
    tick(5_000);
  }
  assert.equal((await check("a", url.replace("variant=1", "variant=2"))).cached, true);
  assert.equal((await check("a", url)).cached, false);
  assert.equal(calls(), 4);
});

test("unsafe URL and obvious listing fail before any caching or extraction", async () => {
  const { check, calls } = setup();
  await assert.rejects(() => check("a", "https://127.0.0.1/products/chair"), { code: "BLOCKED_HOST" });
  await assert.rejects(() => check("a", "https://example.com/collections/chairs"), { code: "PRODUCT_LINK_REQUIRED" });
  assert.equal(calls(), 0);
});

test("actual upstream 429 logs one sanitized event, and cooldown logs no repeat", async () => {
  const events = [];
  let requests = 0;
  const deps = {
    cooldown: createHostCooldown(),
    resolve: async () => [{ address:"93.184.215.14" }],
    requestPage: async () => { requests++; return { status: 429, retryAfter: "120" }; },
    onRateLimit: (event) => events.push(event),
  };
  const secretUrl = url + "&test=not-for-logs";
  for (let i=0; i<2; i++) await assert.rejects(() => extractCompetitorPrice(secretUrl, deps), { code: "RATE_LIMITED" });
  assert.equal(requests, 1);
  assert.equal(events.length, 1);
  assert.equal(events[0].host, "example.com");
  assert.equal(events[0].stage, "shopify_product_json");
  assert.equal(events[0].retryAfterProvided, true);
  assert.ok(events[0].retryAfterSeconds >= 119);
  assert.ok(!JSON.stringify(events).includes("not-for-logs"));
  assert.ok(!JSON.stringify(events).includes("/products/chair"));
});


test("service preserves a longer upstream Retry-After and never replaces it with the five-second gap", async () => {
  let attempts = 0;
  const { check, tick } = setup({
    extract: async () => {
      attempts++;
      if (attempts === 1) {
        const failure = new PriceExtractionError("RATE_LIMITED", "blocked");
        failure.retryAt = 120_000;
        throw failure;
      }
      return sample;
    },
  });
  const isLimited = (e) => e.code === "RATE_LIMITED" && e.retryAt === 120_000;
  await assert.rejects(() => check("a", url), isLimited);
  tick(5_000);
  await assert.rejects(() => check("b", url.replace("example.com","www.example.com")), isLimited);
  tick(114_999);
  await assert.rejects(() => check("a", url), isLimited);
  assert.equal(attempts, 1);
  tick(1);
  assert.equal((await check("a", url)).cached, false);
  assert.equal(attempts, 2);
});
