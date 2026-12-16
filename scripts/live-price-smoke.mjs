/* eslint-env node */
// Only the merchant's own public test target. No affiliate links, credentials,
// checkout operations, scheduled crawling, or automatic retry after a block.
import assert from "node:assert/strict";
import { extractCompetitorPrice } from "../app/competitor-price.server.js";

const url = "https://watosoutdoorsupplies.com/products/weisshorn-camping-folding-chair-portable-outdoor-hiking-fishing-picnic-navy-2pcs";
try {
  const quote = await extractCompetitorPrice(url);
  console.log("Live public product quote:", JSON.stringify(quote));
  assert.match(quote.title || "", /Weisshorn.*Folding Chair.*Navy 2pcs/i);
  assert.ok(Number.isFinite(quote.price) && quote.price > 0, "Expected a positive product price");
  const reference = process.env.EXPECTED_PRICE?.trim();
  if (reference) {
    assert.equal(quote.price, Number(reference), "Live price differs from the independently checked product page; review the current price");
  }
  // Currency may be missing in Shopify's public JSON. Never assume AUD/USD.
  assert.ok(quote.currency === null || quote.currency === "AUD", "Unexpected quote currency; review the target's market");
  console.log(quote.currency === null
    ? "PASS: exact product and price; currency not supplied, manual verification still required."
    : "PASS: exact product, price and AUD currency.");
} catch (error) {
  console.error("Live storefront check did not pass:", error.code || error.name, error.message);
  process.exitCode = 1;
}
