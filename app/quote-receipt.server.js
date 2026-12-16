// Server-signed evidence of a retrieved quote, never an assertion that products match.
// Bind the receipt to the authenticated shop, product, first variant and exact quote.
import { createHmac, timingSafeEqual } from "node:crypto";
import { Buffer } from "node:buffer";

export const QUOTE_TTL = 30 * 60_000;
const productPattern = /^gid:\/\/shopify\/Product\/\d+$/;
const variantPattern = /^gid:\/\/shopify\/ProductVariant\/\d+$/;
export const validComparisonTarget = (productId, variantId) =>
  typeof productId === "string" && productPattern.test(productId) &&
  typeof variantId === "string" && variantPattern.test(variantId);

function signature(body, secret) {
  return createHmac("sha256", secret).update("price-finder-quote-v1:" + body).digest();
}

export function signQuoteReceipt({ secret, shop, productId, variantId, quote }) {
  if (!secret || !validComparisonTarget(productId, variantId) ||
      !Number.isFinite(quote.price) || quote.price < 0 ||
      !Number.isFinite(Date.parse(quote.fetchedAt))) throw new Error("Cannot confirm quote evidence");
  const payload = {
    shop, productId, variantId, url: quote.url, price: quote.price,
    currency: quote.currency || null, source: quote.source, fetchedAt: quote.fetchedAt,
    cached: Boolean(quote.cached), variantTitle: quote.variantTitle || null,
  };
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return body + "." + signature(body, secret).toString("base64url");
}

export function verifyQuoteReceipt({ receipt, secret, shop, productId, variantId, url, price, currency, now = Date.now() }) {
  if (typeof receipt !== "string" || receipt.length > 12000 || !secret) return null;
  try {
    const parts = receipt.split(".");
    if (parts.length !== 2 || !parts.every(p => /^[A-Za-z0-9_-]+$/.test(p))) return null;
    const [body, mac] = parts;
    const supplied = Buffer.from(mac, "base64url");
    const expected = signature(body, secret);
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return null;
    const proof = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    const time = Date.parse(proof.fetchedAt);
    if (proof.shop !== shop || proof.productId !== productId || proof.variantId !== variantId ||
        proof.url !== url || proof.price !== price ||
        (proof.currency && proof.currency !== currency) ||
        !Number.isFinite(time) || time > now + 5000 || now - time > QUOTE_TTL ||
        typeof proof.source !== "string" || !proof.source) return null;
    return {
      competitorSource: proof.source,
      competitorCheckedAt: new Date(time),
      competitorCached: proof.cached === true,
      competitorCurrency: currency,
      competitorCurrencyConfirmed: !proof.currency,
      competitorVariantTitle: proof.variantTitle,
      shopifyVariantId: variantId,
    };
  } catch { return null; }
}
