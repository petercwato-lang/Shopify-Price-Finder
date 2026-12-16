// Bounded, per-shop public-price snapshots and a shared per-retailer start gate.
// Development process only; no sessions, cookies, credentials or database data cached.
import { extractCompetitorPrice, PriceExtractionError, validateUrl, requireProductLink } from "./competitor-price.server.js";

import { findAuthorisedSource, extractAuthorisedStorefrontPrice } from "./authorised-storefront.server.js";

const hostKey = (host) => host.toLowerCase().replace(/\.$/, "").replace(/^www\./, "");
const paced = (retryAt) => {
  const failure = new PriceExtractionError("CHECK_PACED",
    "Price Finder is spacing checks to this retailer. No new website request was sent.");
  failure.retryAt = retryAt;
  return failure;
};

export function createPriceCheckService({
  now = Date.now, extract = extractCompetitorPrice, ttlMs = 30 * 60_000,
  minGapMs = 5_000, maxEntries = 256, maxHosts = 512,
  selectSource = findAuthorisedSource, extractAuthorised = extractAuthorisedStorefrontPrice,
} = {}) {
  const snapshots = new Map();
  const hosts = new Map();
  const inFlight = new Set();
  async function checkPrice(shop, raw) {
    const url = requireProductLink(validateUrl(raw));
    // Preserve the full URL, including variant and market query parameters.
    // Scope snapshots to the authenticated shop; never reuse a tenant's URL in another shop.
    const source = selectSource(shop, url);
    const key = JSON.stringify([shop, url.href, source?.shopDomain ?? null, source?.country ?? null, source?.currency ?? null]);
    const time = now();
    for (const [id, entry] of snapshots) {
      if (entry.expiresAt <= time) snapshots.delete(id);
    }
    const snapshot = snapshots.get(key);
    if (snapshot) {
      snapshots.delete(key);
      snapshots.set(key, snapshot);
      return { ...snapshot.quote, cached: true };
    }

    // Reserve the input retailer while a check is in flight, then wait five
    // seconds after it finishes. Existing upstream Retry-After cooldowns still apply,
    // including to independently validated redirect destinations.
    for (const [id, entry] of hosts) {
      if (!entry.active && entry.until <= time) hosts.delete(id);
    }
    const host = hostKey(source?.retailer ?? url.hostname);
    const existing = hosts.get(host);
    if (existing?.upstreamFailure) throw existing.upstreamFailure;
    if (existing) throw paced(existing.active ? time + minGapMs : existing.until);
    if (hosts.size >= maxHosts) throw paced(time + minGapMs);
    const reservation = { active: true, until: time + minGapMs };
    hosts.set(host, reservation);
    const pending = { shop, invalidated: false };
    inFlight.add(pending);
    try {
      // Decide the source before issuing a request. Never try another source after failure.
      const quote = source ? await extractAuthorised(url.href, source) : await extract(url.href);
      if (!pending.invalidated) {
        if (snapshots.size >= maxEntries) snapshots.delete(snapshots.keys().next().value);
        snapshots.set(key, { shop, quote: { ...quote }, expiresAt: now() + ttlMs });
      }
      return { ...quote, cached: false };
    } catch (cause) {
      if (cause instanceof PriceExtractionError && cause.code === "RATE_LIMITED" && Number.isFinite(cause.retryAt)) {
        reservation.upstreamFailure = cause;
        reservation.until = cause.retryAt;
      }
      throw cause;
    } finally {
      inFlight.delete(pending);
      reservation.active = false;
      reservation.until = Math.max(reservation.until, now() + minGapMs);
    }
  }
  checkPrice.clearShop = (shop) => {
    for (const [key, entry] of snapshots) {
      if (entry.shop === shop) snapshots.delete(key);
    }
    for (const pending of inFlight) {
      if (pending.shop === shop) pending.invalidated = true;
    }
  };
  return checkPrice;
}

export const checkCompetitorPrice = createPriceCheckService();
export const clearShopPriceSnapshots = (shop) => checkCompetitorPrice.clearShop(shop);
