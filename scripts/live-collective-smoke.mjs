/* eslint-env node */
// Bounded, on-demand read-only check of a genuine Collective match.
// No affiliate URLs, customer data, store writes, or retrying blocked sites.
import assert from "node:assert/strict";
import { extractCompetitorPrice } from "../app/competitor-price.server.js";

const targets = [
  {name: "Wato’s Outdoor Supplies", url: "https://watosoutdoorsupplies.com/products/biker-swag", expected: process.env.EXPECTED_WATOS_PRICE},
  {name: "Mr Swagman", url: "https://mrswagman.com.au/products/biker-swag-mr-swagman", expected: process.env.EXPECTED_PARTNER_PRICE},
];
try {
  const quotes = [];
  for (const target of targets) {
    const quote = await extractCompetitorPrice(target.url);
    console.log("Live Collective quote:", JSON.stringify({store: target.name, ...quote}));
    assert.match(quote.title || "", /\bBiker Swag\b/i);
    assert.ok(Number.isFinite(quote.price) && quote.price > 0);
    assert.ok(quote.currency === null || quote.currency === "AUD", "Non-AUD price: do not compare");
    if (target.expected?.trim()) {
      assert.equal(quote.price, Number(target.expected), "Price differs from the independent public-page reference; review the actual current price");
    }
    quotes.push(quote);
  }
  const referenceCurrenciesSupplied = quotes.every(q => q.currency === "AUD");
  const difference = Math.round((quotes[0].price - quotes[1].price) * 100) / 100;
  const percent = Math.round((difference / quotes[1].price) * 10000) / 100;
  console.log("Collective comparison:", JSON.stringify({
    exactModel: "Mr Swagman Biker Swag", difference, percent,
    currencyConfirmedByExtractor: referenceCurrenciesSupplied,
    needsManualCurrencyVerification: !referenceCurrenciesSupplied,
  }));
  console.log("PASS: both matching products extracted; verify currency before applying any quote lacking AUD.");
} catch (error) {
  console.error("Live Collective check did not pass:", error.code || error.name, error.message);
  process.exitCode = 1;
}
