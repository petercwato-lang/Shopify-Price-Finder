// Operator-approved public Storefront API readings, never an automatic fallback.
// The development pilot uses only the owner's own Wato's store. No private tokens.
import { PriceExtractionError, validateUrl, parsePrice, requestStorefrontProduct } from "./competitor-price.server.js";

const err = (code, message) => new PriceExtractionError(code, message);
const shopPattern = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/;
const hostPattern = /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$/;
export const normaliseRetailerHost = (host) => host.toLowerCase().replace(/\.$/, "").replace(/^www\./, "");

const pilot = Object.freeze({
  tenant: "price-finder-test-store.myshopify.com",
  retailer: "watosoutdoorsupplies.com",
  shopDomain: "a531d9-4.myshopify.com",
  country: "AU",
  currency: "AUD",
});

// Production defaults to no authorised retailers. A deployment operator may
// explicitly configure a bounded, tenant-scoped list after retailer consent.
// An invalid or ambiguous mapping fails closed; no credentials in configuration.
export function authorisedSources(tenant, env = process.env) {
  let configured = [];
  if (env.PRICE_FINDER_AUTHORISED_STOREFRONTS) {
    try {
      if (env.PRICE_FINDER_AUTHORISED_STOREFRONTS.length > 24_000) throw Error();
      configured = JSON.parse(env.PRICE_FINDER_AUTHORISED_STOREFRONTS);
      if (!Array.isArray(configured) || configured.length > 64) throw Error();
      for (const row of configured) {
        if (!row || typeof row.tenant !== "string" || !shopPattern.test(row.tenant) ||
            typeof row.retailer !== "string" || !hostPattern.test(row.retailer) ||
            normaliseRetailerHost(row.retailer) !== row.retailer ||
            typeof row.shopDomain !== "string" || !shopPattern.test(row.shopDomain) ||
            typeof row.country !== "string" || !/^[A-Z]{2}$/.test(row.country) ||
            typeof row.currency !== "string" || !/^[A-Z]{3}$/.test(row.currency)) throw Error();
      }
    } catch {
      throw err("SOURCE_CONFIG_INVALID", "The authorised storefront configuration is invalid.");
    }
  }
  const rows = configured.filter(row => row.tenant === tenant);
  if (env.NODE_ENV === "development" && tenant === pilot.tenant &&
      !rows.some(row => row.retailer === pilot.retailer || row.shopDomain === pilot.shopDomain)) {
    rows.push(pilot);
  }
  const hosts = new Set();
  for (const row of rows) {
    for (const host of new Set([row.retailer, row.shopDomain])) {
      if (hosts.has(host)) throw err("SOURCE_CONFIG_INVALID", "Duplicate authorised storefront mapping.");
      hosts.add(host);
    }
  }
  return rows;
}

export function findAuthorisedSource(tenant, url, env = process.env) {
  const host = normaliseRetailerHost(url.hostname);
  return authorisedSources(tenant, env).find(row => host === row.retailer || host === row.shopDomain) ?? null;
}

const isOwnStoreReference = (source) => source.tenant === source.shopDomain || source === pilot;

export function publicAuthorisedSources(tenant) {
  try {
    return authorisedSources(tenant).map(row =>
      ({ hosts: [row.retailer, row.shopDomain], country: row.country, currency: row.currency, ownStore: isOwnStoreReference(row) }));
  } catch (cause) {
    if (cause instanceof PriceExtractionError && cause.code === "SOURCE_CONFIG_INVALID") return [];
    throw cause;
  }
}

// Only public catalogue fields. Context selects the agreed buyer country;
// no orders, customer access, mutations, or impersonation of buyer traffic.
export const PRODUCT_PRICE_QUERY = `query PriceFinderProduct($handle: String!, $country: CountryCode!) @inContext(country: $country) {
  product(handle: $handle) {
    title
    handle
    variants(first: 25) {
      nodes {
        id
        title
        price { amount currencyCode }
        compareAtPrice { amount currencyCode }
        availableForSale
        currentlyNotInStock
      }
      pageInfo { hasNextPage }
    }
  }
}`;

const variantError = () => err("AMBIGUOUS_PRICE", "Choose the exact product variant and paste its variant-specific link, or enter the verified price manually.");

export function parseStorefrontQuote(data, url, source, handle, variantId) {
  if (data?.errors?.length) throw err("STOREFRONT_API_ERROR", "The authorised Shopify API did not permit this product query. No public-page fallback was attempted.");
  const product = data?.data?.product;
  if (!product || product.handle !== handle) throw err("NO_PRICE_FOUND", "This product was not available from the authorised Storefront API.");
  if (data?.extensions?.context?.country !== source.country) {
    throw err("MARKET_UNVERIFIED", "The authorised Shopify API did not confirm the requested market. Enter the verified price manually.");
  }
  const nodes = product.variants?.nodes;
  if (!Array.isArray(nodes) || nodes.length === 0) throw variantError();
  const variant = variantId ? nodes.find(v => v.id === "gid://shopify/ProductVariant/" + variantId) :
    (nodes.length === 1 && product.variants.pageInfo?.hasNextPage === false ? nodes[0] : null);
  if (!variant) throw variantError();
  const price = parsePrice(variant.price?.amount);
  if (price === null || variant.price?.currencyCode !== source.currency) {
    throw err("CURRENCY_MISMATCH", "The authorised Shopify API did not return a valid price in " + source.currency + ".");
  }
  const regular = variant.compareAtPrice?.currencyCode === source.currency ? parsePrice(variant.compareAtPrice.amount) : null;
  return {
    price, compareAtPrice: regular > price ? regular : null, currency: source.currency,
    availability: variant.availableForSale === false ? "out_of_stock" :
      variant.availableForSale === true && variant.currentlyNotInStock === true ? "backorder" :
      variant.availableForSale === true && variant.currentlyNotInStock === false ? "in_stock" : "unknown",
    title: typeof product.title === "string" ? product.title.slice(0, 300) : null,
    variantTitle: typeof variant.title === "string" ? variant.title.slice(0, 160) : null,
    source: "Authorised Shopify Storefront API (" + source.country + ")" + (isOwnStoreReference(source) ? " · Own-store reference" : " · Authorised retailer"),
    url: url.href, fetchedAt: new Date().toISOString(),
  };
}

export async function extractAuthorisedStorefrontPrice(raw, source, deps = {}) {
  const url = validateUrl(raw);
  const host = normaliseRetailerHost(url.hostname);
  if (!source || ![source.retailer, source.shopDomain].includes(host) || !shopPattern.test(source.shopDomain)) {
    throw err("SOURCE_NOT_AUTHORISED", "This retailer is not configured as an authorised Shopify source.");
  }
  // The market is selected by explicit operator configuration, not guessed.
  const match = url.pathname.match(/^\/(?:[a-z]{2}-([a-z]{2})\/)?(?:collections\/[a-z0-9-]+\/)?products\/([a-z0-9][a-z0-9-]*)\/?$/i);
  if (!match || (match[1] && match[1].toUpperCase() !== source.country)) {
    throw err("PRODUCT_LINK_REQUIRED", "Use a direct product link in the authorised retailer's configured market.");
  }
  const variants = url.searchParams.getAll("variant");
  if (variants.length > 1 || (variants.length && !/^\d{1,20}$/.test(variants[0]))) throw variantError();
  // Reject explicit alternate market/country/currency parameters rather than ignoring them.
  if ([...url.searchParams.keys()].some(key => /^(market|country|currency|locale)$/i.test(key))) {
    throw err("MARKET_UNVERIFIED", "Use the direct product URL without a different market or currency selection.");
  }
  const data = await requestStorefrontProduct(source.shopDomain, PRODUCT_PRICE_QUERY,
    { handle: match[2], country: source.country }, deps);
  return parseStorefrontQuote(data, url, source, match[2], variants[0]);
}
