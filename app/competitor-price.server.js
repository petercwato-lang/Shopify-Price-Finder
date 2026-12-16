// Adapted from Frank's 7 Dec proposal. Public, read-only structured prices.
// No browser, dependencies, cookies, Shopify credentials, or database writes.
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { request as httpsRequest } from "node:https";

export class PriceExtractionError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "PriceExtractionError";
    this.code = code;
  }
}
const error = (code, message) => new PriceExtractionError(code, message);
const DEFAULT_COOLDOWN_MS = 60_000;

// Retry-After can be delta seconds or an HTTP date. Never retry before the
// retailer's requested time; absent/invalid headers get a conservative minute.
export function retryAtFromHeader(value, now = Date.now()) {
  const header = typeof value === "string" ? value.trim() : "";
  const seconds = /^\d+$/.test(header) ? Number(header) : NaN;
  const timestamp = Number.isSafeInteger(seconds)
    ? Math.min(8.64e15, now + seconds * 1000)
    : /^[A-Za-z]{3},/.test(header) ? Date.parse(header) : NaN;
  return Math.max(now + DEFAULT_COOLDOWN_MS, Number.isFinite(timestamp) ? timestamp : 0);
}

const rateLimited = (retryAt = Date.now() + DEFAULT_COOLDOWN_MS, retryAfterProvided = false) => {
  const failure = error("RATE_LIMITED", "The competitor website is limiting automated price checks (HTTP 429). Open its product page and enter the verified price manually, or wait before checking again.");
  failure.retryAt = retryAt;
  failure.retryAfterProvided = retryAfterProvided;
  return failure;
};

// A bounded in-process cooldown across shops and product links on the same
// hostname. Not a distributed production quota; cleared by a server restart.
export function createHostCooldown({ now = Date.now, maxHosts = 512 } = {}) {
  const entries = new Map();
  const key = (host) => host.toLowerCase().replace(/\.$/, "").replace(/^www\./, "");
  function prune() {
    for (const [host, until] of entries) {
      if (until <= now()) entries.delete(host);
    }
  }
  return {
    check(host) {
      prune();
      const until = entries.get(key(host));
      if (until) throw rateLimited(until);
    },
    record(host, until) {
      prune();
      const id = key(host);
      if (!entries.has(id) && entries.size >= maxHosts) {
        // Preserve longer cooldowns where possible; keep memory bounded.
        let earliest = null;
        for (const entry of entries) {
          if (!earliest || entry[1] < earliest[1]) earliest = entry;
        }
        if (earliest) entries.delete(earliest[0]);
      }
      entries.set(id, Math.max(entries.get(id) || 0, until));
    },
  };
}
const hostCooldown = createHostCooldown();
const TIME_LIMIT = 8000;
const BYTE_LIMIT = 2 * 1024 * 1024;
const MAX_REQUESTS = 4;

export function validateUrl(raw) {
  const input = String(raw ?? "").trim();
  if (!input || input.length > 2048) throw error("INVALID_URL", "Enter a public HTTPS product link.");
  let url;
  try {
    url = new URL(/^[a-z][a-z\d+.-]*:/i.test(input) ? input : "https://" + input);
  } catch {
    throw error("INVALID_URL", "Enter a valid product link.");
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (url.protocol !== "https:" || url.username || url.password || url.port ||
      isIP(host.replace(/^\[|\]$/g, "")) || !host.includes(".") ||
      /(?:^|\.)(localhost|local|internal|home|lan|test|invalid)$/.test(host)) {
    throw error("BLOCKED_HOST", "Only public HTTPS website names on the standard port are allowed.");
  }
  url.hash = "";
  return url;
}

// Reject obvious listing/home URLs before any DNS or outbound request.
// Do not require one platform's product path: many retailers use other URLs.
export function requireProductLink(url) {
  const path = url.pathname.replace(/^\/[a-z]{2}(?:-[a-z]{2})?(?=\/|$)/i, "") || "/";
  if ((/^\/?$/.test(path) && !url.search) ||
      (/^\/collections(?:\/|$)/i.test(path) && !/\/products\/[^/]+\/?$/i.test(path)) ||
      /^\/(?:search|cart|checkout|account)(?:\/|$)/i.test(path)) {
    throw error("PRODUCT_LINK_REQUIRED", "Use the direct link to one individual product, not a homepage, collection, search results or cart.");
  }
  return url;
}

// Deliberately IPv4-only: never dial an unvalidated IPv6 or IPv4-mapped address.
export function publicIPv4(ip) {
  if (isIP(ip) !== 4) return false;
  const [a, b, c] = ip.split(".").map(Number);
  return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99))) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113));
}

function remaining(deadline) {
  const time = deadline - Date.now();
  if (time <= 0) throw error("TIMEOUT", "The website took too long. Enter the price manually.");
  return time;
}

async function resolveAddress(host, deadline, resolve = lookup) {
  let timer;
  try {
    const rows = await Promise.race([
      resolve(host, { all: true, family: 4 }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(error("TIMEOUT", "Website lookup timed out.")), remaining(deadline));
      }),
    ]);
    if (!rows.length || rows.some((row) => !publicIPv4(row.address))) {
      throw error("BLOCKED_HOST", "The website does not resolve to a public IPv4 address.");
    }
    return rows[0].address;
  } catch (cause) {
    if (cause instanceof PriceExtractionError) throw cause;
    throw error("HTTP_ERROR", "Could not resolve the competitor website.");
  } finally {
    clearTimeout(timer);
  }
}

export function pinnedLookup(ip) {
  if (!publicIPv4(ip)) throw error("BLOCKED_HOST", "Unsafe destination.");
  return (_host, options, callback) => {
    if (options?.all) callback(null, [{ address: ip, family: 4 }]);
    else callback(null, ip, 4);
  };
}

export function requestPage(url, ip, budget, requestImpl = httpsRequest, postBody = null) {
  return new Promise((resolve, reject) => {
    let timer;
    let req;
    let settled = false;
    const finish = (failure, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (failure) { req?.destroy(); reject(failure); }
      else resolve(value);
    };
    // Keep the original host for TLS certificate validation and HTTP Host,
    // but connect ONLY to the exact IPv4 address we checked, without re-resolving.
    req = requestImpl(url, {
      method: postBody === null ? "GET" : "POST", agent: false, family: 4, autoSelectFamily: false,
      lookup: pinnedLookup(ip),
      headers: {
        "user-agent": "ShopifyPriceFinder/0.1 (public product price check)",
        accept: "application/json,text/html,text/javascript;q=0.9",
        "accept-encoding": "identity",
        ...(postBody === null ? {} : { "content-type": "application/json", "content-length": Buffer.byteLength(postBody) }),
      },
    }, (res) => {
      res.on("error", () => finish(error("HTTP_ERROR", "Website response failed.")));
      const status = res.statusCode ?? 0;
      if ([301, 302, 303, 307, 308].includes(status)) {
        res.destroy();
        finish(null, { status, location: res.headers.location });
        return;
      }
      if (status === 429) {
        res.destroy();
        finish(rateLimited(retryAtFromHeader(res.headers["retry-after"]), typeof res.headers["retry-after"] === "string"));
        return;
      }
      if ([401, 403, 430].includes(status)) {
        res.destroy();
        finish(error("ACCESS_RESTRICTED", "The website denied automated access (HTTP " + status + "). Enter the verified price manually."));
        return;
      }
      if (status !== 200) {
        res.destroy();
        finish(error("HTTP_ERROR", "Website returned HTTP " + status + "."));
        return;
      }
      const type = String(res.headers["content-type"] ?? "");
      if (!/^(text\/html|application\/json|application\/ld\+json|text\/javascript|application\/javascript|text\/plain)(?:;|$)/i.test(type) ||
          (res.headers["content-encoding"] && res.headers["content-encoding"] !== "identity")) {
        res.destroy();
        finish(error("UNSUPPORTED_CONTENT", "Website returned unsupported or compressed content."));
        return;
      }
      if (Number(res.headers["content-length"]) > budget.bytes) {
        res.destroy();
        finish(error("TOO_LARGE", "Website response is too large."));
        return;
      }
      const chunks = [];
      res.on("data", (chunk) => {
        budget.bytes -= chunk.length;
        if (budget.bytes < 0) {
          finish(error("TOO_LARGE", "Website response is too large."));
          res.destroy();
        } else chunks.push(chunk);
      });
      res.on("end", () => finish(null, { status, text: Buffer.concat(chunks).toString("utf8"), retryAfter: typeof res.headers["retry-after"] === "string" ? res.headers["retry-after"] : undefined }));
      res.on("aborted", () => finish(error("HTTP_ERROR", "Website response was interrupted.")));
    });
    req.on("error", () => finish(error("HTTP_ERROR", "Could not reach the competitor website.")));
    try {
      timer = setTimeout(() => finish(error("TIMEOUT", "The website took too long.")), remaining(budget.deadline));
      if (postBody === null) req.end();
      else req.end(postBody);
    } catch (cause) { finish(cause); }
  });
}

async function safePage(raw, budget, deps, stage) {
  let url = validateUrl(raw);
  for (let hop = 0; hop <= 2; hop++) {
    if (++budget.requests > MAX_REQUESTS) throw error("LIMIT", "Website required too many requests.");
    const cooldown = deps.cooldown ?? hostCooldown;
    cooldown.check(url.hostname);
    const ip = await resolveAddress(url.hostname, budget.deadline, deps.resolve);
    let page;
    try {
      page = await (deps.requestPage ?? requestPage)(url, ip, budget);
      if (page.status === 429) throw rateLimited(retryAtFromHeader(page.retryAfter), typeof page.retryAfter === "string");
      if ([401, 403, 430].includes(page.status)) throw error("ACCESS_RESTRICTED", "The website denied automated access (HTTP " + page.status + "). Enter the verified price manually.");
    } catch (cause) {
      if (cause.code === "RATE_LIMITED") {
        const until = cause.retryAt ?? Date.now() + DEFAULT_COOLDOWN_MS;
        cooldown.record(url.hostname, until);
        // Actual upstream 429 only; cooldown checks above never make or log another request.
        // Do not log URL paths, query strings, cookies, headers, tokens or merchant IDs.
        const diagnostic = {
          event: cause.upstreamStatus === 200 ? "graphql_throttled" : "upstream_rate_limited", at: new Date().toISOString(),
          host: url.hostname, stage, status: cause.upstreamStatus ?? 429,
          retryAfterProvided: Boolean(cause.retryAfterProvided),
          retryAfterSeconds: Math.max(1, Math.ceil((until - Date.now()) / 1000)),
        };
        try {
          if (deps.onRateLimit) deps.onRateLimit(diagnostic);
          else console.warn("[price-check]", JSON.stringify(diagnostic));
        } catch { /* Diagnostics must not override the original failure. */ }
      }
      throw cause;
    }
    remaining(budget.deadline);
    if (page.location && [301, 302, 303, 307, 308].includes(page.status)) {
      if (hop === 2) throw error("LIMIT", "Website redirected too many times.");
      url = validateUrl(new URL(page.location, url).href);
      continue;
    }
    if (page.status !== 200 || typeof page.text !== "string") throw error("HTTP_ERROR", "Website could not be read.");
    return { ...page, url: url.href };
  }
  throw error("LIMIT", "Website redirected too many times.");
}

// Separate, fixed-destination transport for an operator-approved Shopify source.
// No arbitrary URL POST, credentials, redirects, checkout, mutations or fallback.
export async function requestStorefrontProduct(shopDomain, query, variables, deps = {}) {
  if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(shopDomain)) {
    throw error("SOURCE_CONFIG_INVALID", "Invalid authorised Shopify source.");
  }
  const endpoint = "https://" + shopDomain + "/api/2026-10/graphql.json";
  const budget = { deadline: Date.now() + TIME_LIMIT, bytes: 256 * 1024, requests: 0 };
  const body = JSON.stringify({ query, variables });
  const request = deps.postPage ?? ((url, ip, limit, payload) => requestPage(url, ip, limit, httpsRequest, payload));
  const page = await safePage(endpoint, budget, {
    ...deps,
    requestPage: async (url, ip, limit) => {
      const response = await request(url, ip, limit, body);
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        throw error("ACCESS_RESTRICTED", "The authorised API redirected. No additional request was made.");
      }
      // GraphQL can return a throttle inside HTTP 200. Observe the same cooldown
      // and never retry or switch to the public product page.
      if (response.status === 200 && typeof response.text === "string") {
        let data;
        try { data = JSON.parse(response.text); }
        catch { throw error("UNSUPPORTED_CONTENT", "The authorised API did not return JSON."); }
        if (Array.isArray(data?.errors) && data.errors.some(e => e?.extensions?.code === "THROTTLED")) {
          const failure = rateLimited(retryAtFromHeader(response.retryAfter), typeof response.retryAfter === "string");
          failure.upstreamStatus = 200;
          failure.message = "The authorised Shopify API reported throttling. Wait before checking again, or enter the verified price manually.";
          throw failure;
        }
      }
      return response;
    },
  }, "authorised_storefront_graphql");
  return JSON.parse(page.text);
}

// Machine-readable single prices only. No guessing from ranges or page text.
export function parsePrice(value) {
  if (typeof value !== "number" && typeof value !== "string") return null;
  const str = String(value).trim();
  if (!/^(?:\d+(?:\.\d+)?|\d{1,3}(?:,\d{3})+(?:\.\d+)?)$/.test(str)) return null;
  const n = Number(str.replace(/,/g, ""));
  return Number.isFinite(n) && n >= 0 && n <= 1e9 ? n : null;
}
const currencyCode = (value) => /^[A-Z]{3}$/.test(String(value ?? "").toUpperCase()) ? String(value).toUpperCase() : null;
export function availabilityFrom(value) {
  if (value === true) return "in_stock";
  if (value === false) return "out_of_stock";
  const token = String(value ?? "").split(/[/#]/).pop().toLowerCase().replace(/[_ -]/g, "");
  if (["outofstock", "unavailable", "soldout", "discontinued"].includes(token)) return "out_of_stock";
  if (["preorder", "presale", "backorder"].includes(token)) return "preorder";
  if (["instock", "available", "limitedavailability", "onlineonly"].includes(token)) return "in_stock";
  return "unknown";
}
function result({ price, compareAtPrice = null, currency = null, availability = "unknown", title = null, source, url }) {
  if (price === null) return null;
  return { price, compareAtPrice: compareAtPrice > price ? compareAtPrice : null,
    currency: currencyCode(currency), availability, title: typeof title === "string" ? title.slice(0, 300) : null,
    source, url, fetchedAt: new Date().toISOString() };
}
const ambiguous = () => error("AMBIGUOUS_PRICE", "Multiple products or variants have different prices. Enter the exact matching price manually.");

export function parseShopifyJson(text, url) {
  const data = JSON.parse(text);
  const variants = data?.variants;
  if (!Array.isArray(variants) || !variants.length) return null;
  const selectedId = new URL(url).searchParams.get("variant");
  const variant = selectedId ? variants.find((v) => String(v.id) === selectedId) : variants[0];
  if (!variant || (!selectedId && variants.some((v) => v.price !== variant.price || v.available !== variant.available))) throw ambiguous();
  const price = parsePrice(variant.price);
  const regular = parsePrice(variant.compare_at_price);
  return result({ price: price === null ? null : price / 100, compareAtPrice: regular === null ? null : regular / 100,
    currency: data.currency, availability: availabilityFrom(variant.available), title: data.title, source: "Shopify product JSON", url });
}

export function parseWooJson(text, url, slug) {
  const data = JSON.parse(text);
  if (!Array.isArray(data) || data.length !== 1 || data[0].slug !== slug) return null;
  const product = data[0];
  if (product.type !== "simple" || product.prices?.price_range) throw ambiguous();
  const prices = product.prices;
  if (!prices || !Number.isInteger(prices.currency_minor_unit) || prices.currency_minor_unit < 0 || prices.currency_minor_unit > 3) return null;
  const price = parsePrice(prices.price), regular = parsePrice(prices.regular_price);
  const divisor = 10 ** prices.currency_minor_unit;
  return result({ price: price === null ? null : price / divisor, compareAtPrice: regular === null ? null : regular / divisor,
    currency: prices.currency_code, availability: availabilityFrom(product.is_in_stock), title: product.name, source: "WooCommerce Store API", url });
}

function productNodes(node, found, depth = 0) {
  if (!node || typeof node !== "object" || depth > 20 || found.length > 1) return;
  if (Array.isArray(node)) {
    for (const item of node) productNodes(item, found, depth + 1);
    return;
  }
  if ([node["@type"]].flat().includes("Product")) found.push(node);
  else for (const key of ["@graph", "mainEntity", "itemListElement", "item"]) productNodes(node[key], found, depth + 1);
}

export function parseJsonLd(html, url) {
  const found = [];
  for (const [, raw] of html.matchAll(/<script\b[^>]*\btype\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script\s*>/gi)) {
    let parsed;
    try { parsed = JSON.parse(raw.trim()); } catch { continue; }
    productNodes(parsed, found);
  }
  if (found.length > 1) throw ambiguous();
  const product = found[0];
  if (!product) return null;
  if (Array.isArray(product.offers) && product.offers.length !== 1) throw ambiguous();
  const offer = Array.isArray(product.offers) ? product.offers[0] : product.offers;
  if (!offer) return null;
  if (offer.lowPrice != null || offer.highPrice != null) {
    // AggregateOffer highPrice is not a regular/compare-at price.
    if (parsePrice(offer.lowPrice) === null || parsePrice(offer.lowPrice) !== parsePrice(offer.highPrice)) throw ambiguous();
  }
  return result({ price: parsePrice(offer.price ?? offer.lowPrice), currency: offer.priceCurrency,
    availability: availabilityFrom(offer.availability), title: product.name, source: "Product structured data", url });
}

function meta(html, name) {
  for (const [tag] of html.matchAll(/<meta\b[^>]*>/gi)) {
    const attrs = Object.fromEntries([...tag.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].map((m) => [m[1].toLowerCase(), m[2] ?? m[3]]));
    if ((attrs.property ?? attrs.name ?? attrs.itemprop) === name) return attrs.content;
  }
  return null;
}
export function parseMeta(html, url) {
  const amount = meta(html, "product:price:amount") ?? meta(html, "og:price:amount");
  const price = parsePrice(amount);
  return result({ price, currency: meta(html, "product:price:currency") ?? meta(html, "og:price:currency"),
    title: meta(html, "og:title"), availability: availabilityFrom(meta(html, "product:availability")), source: "Product meta tags", url });
}

export async function extractCompetitorPrice(raw, deps = {}) {
  const url = requireProductLink(validateUrl(raw));
  const budget = { deadline: Date.now() + TIME_LIMIT, bytes: BYTE_LIMIT, requests: 0 };
  // Try a lightweight platform endpoint first. Only ordinary HTTP/parse failures
  // fall back; safety, size, timeout and ambiguity failures stop immediately.
  const shop = url.pathname.match(/^(.*\/products\/)([a-z0-9][a-z0-9-]*)(?:\/)?$/i);
  const woo = url.pathname.match(/^\/product\/([a-z0-9][a-z0-9-]*)\/?$/i);
  if (shop || woo) {
    try {
      const api = new URL(shop ? shop[1] + shop[2] + ".js" : "/wp-json/wc/store/v1/products", url.origin);
      if (woo) api.searchParams.set("slug", woo[1]);
      const page = await safePage(api.href, budget, deps, shop ? "shopify_product_json" : "woocommerce_store_api");
      const final = new URL(page.url);
      if (final.pathname === api.pathname && (!woo || final.searchParams.get("slug") === woo[1])) {
        const parsed = shop ? parseShopifyJson(page.text, url.href) : parseWooJson(page.text, url.href, woo[1]);
        if (parsed) return parsed;
      }
    } catch (cause) {
      if (!(cause instanceof SyntaxError) && !["HTTP_ERROR", "UNSUPPORTED_CONTENT"].includes(cause.code)) throw cause;
    }
  }
  const page = await safePage(url.href, budget, deps, "product_html");
  requireProductLink(new URL(page.url));
  const parsed = parseJsonLd(page.text, page.url) ?? parseMeta(page.text, page.url);
  if (!parsed) throw error("NO_PRICE_FOUND", "No reliable structured price found. Enter the price manually.");
  return parsed;
}
