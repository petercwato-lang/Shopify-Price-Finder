import assert from "node:assert/strict";
import test from "node:test";
import { signQuoteReceipt, verifyQuoteReceipt, QUOTE_TTL } from "../app/quote-receipt.server.js";
import { comparisonIsVerified, comparisonView } from "../app/comparison-evidence.js";

const now = Date.parse("2026-12-16T05:00:00.000Z");
const secret = "synthetic-test-secret";
const shop = "shop-a.myshopify.com";
const productId = "gid://shopify/Product/123";
const variantId = "gid://shopify/ProductVariant/456";
const quote = { price: 310, url: "https://retailer.example/products/swag?variant=5", currency: "AUD",
  source: "Shopify product JSON", fetchedAt: new Date(now).toISOString(), cached: true, variantTitle: "Canvas" };
const input = { secret, shop, productId, variantId, url: quote.url, price: quote.price, currency: "AUD", now };
const token = signQuoteReceipt({ secret, shop, productId, variantId, quote });

test("signed quote preserves source, original checked time, variant and cached flag", () => {
  const evidence = verifyQuoteReceipt({...input, receipt: token, now: now + 10});
  assert.deepEqual(evidence, {
    competitorSource: quote.source, competitorCheckedAt: new Date(now),
    competitorCached: true, competitorCurrency: "AUD", competitorCurrencyConfirmed: false,
    competitorVariantTitle: "Canvas", shopifyVariantId: variantId,
  });
});
test("reject forged, expired, cross-shop and mismatched product, variant, currency, price or URL", () => {
  for (const fields of [
    { receipt: token + "bad" }, { secret: "wrong" }, { now: now + QUOTE_TTL + 1 },
    { shop: "shop-b.myshopify.com" }, { productId: "gid://shopify/Product/1" },
    { variantId: "gid://shopify/ProductVariant/2" }, { currency: "USD" },
    { price: 309 }, { url: "https://retailer.example/products/swag?variant=6" },
  ]) assert.equal(verifyQuoteReceipt({...input, receipt: token, ...fields}), null);
});
test("unknown retrieved currency remains explicitly merchant-confirmed", () => {
  const receipt = signQuoteReceipt({ secret, shop, productId, variantId, quote: {...quote, currency: null} });
  const evidence = verifyQuoteReceipt({...input, receipt});
  assert.equal(evidence.competitorCurrency, "AUD");
  assert.equal(evidence.competitorCurrencyConfirmed, true);
});
test("legacy rows are preserved but not presented as verified or different-currency prices", () => {
  assert.equal(comparisonView({competitorPrice: 310}).competitorSource, null);
  assert.equal(comparisonIsVerified({comparison: {competitorPrice: 310}, variantId, currency: "AUD"}), false);
  const comparison = {competitorSource:"manual", competitorCurrency:"AUD", shopifyVariantId:variantId};
  assert.equal(comparisonIsVerified({comparison, variantId, currency: "AUD"}), true);
  assert.equal(comparisonIsVerified({comparison, variantId, currency: "USD"}), false);
  assert.equal(comparisonIsVerified({comparison, variantId: "gid://shopify/ProductVariant/999", currency: "AUD"}), false);
});
