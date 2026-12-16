import { validComparisonTarget, verifyQuoteReceipt } from "./quote-receipt.server.js";
import { comparisonSelect, comparisonView } from "./comparison-evidence.js";

function normalizeCompetitorUrl(value) {
  const trimmed = String(value || "").trim();
  if (!trimmed) return "";
  if (trimmed.length > 2048) return null;
  const candidate = /^[a-zA-Z][a-zA-Z\d+.-]*:\/\//.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const parsedUrl = new URL(candidate);
    if (!["http:", "https:"].includes(parsedUrl.protocol)) return null;
    if (!parsedUrl.hostname || !parsedUrl.hostname.includes(".") || parsedUrl.username || parsedUrl.password) return null;
    return parsedUrl.toString();
  } catch { return null; }
}

const reply = (data, status = 200) => Response.json(data, {
  status, headers: { "Cache-Control": "no-store" },
});

export async function saveComparison({ request, db, authenticate, quoteSecret }) {
  const { session, admin } = await authenticate.admin(request);
  if (request.method !== "POST") return reply({ success: false, error: "Use POST." }, 405);
  let formData;
  try { formData = await request.formData(); }
  catch { return reply({ success: false, error: "Invalid comparison request." }, 400); }

  const productId = String(formData.get("productId") || "");
  const variantId = String(formData.get("variantId") || "");
  const currency = String(formData.get("currency") || "");
  const shopifyPriceValue = String(formData.get("shopifyPrice") || "").trim();
  const competitorPriceValue = String(formData.get("competitorPrice") || "").trim();
  const fail = (error, status = 400) => reply({ success: false, productId, error }, status);

  if (!validComparisonTarget(productId, variantId)) return fail("Refresh and select a valid Shopify product variant.");
  if (!/^[A-Z]{3}$/.test(currency)) return fail("Refresh to verify the store currency.");
  if (formData.get("matchConfirmed") !== "yes") return fail("Confirm the exact product, variant, pack size, sale price and currency before saving.");
  const shopifyPrice = Number(shopifyPriceValue);
  const competitorPrice = Number(competitorPriceValue);
  if (!shopifyPriceValue || !Number.isFinite(shopifyPrice) || shopifyPrice < 0) return fail("Shopify price is invalid.");
  if (!competitorPriceValue || !Number.isFinite(competitorPrice) || competitorPrice < 0) return fail("Enter a valid competitor price.");
  const competitorUrl = normalizeCompetitorUrl(formData.get("competitorUrl"));
  if (competitorUrl === null) return fail("Enter a valid competitor product link.");

  const receipt = String(formData.get("quoteReceipt") || "");
  const evidence = receipt ? verifyQuoteReceipt({
    receipt, secret: quoteSecret, shop: session.shop, productId, variantId, url: competitorUrl,
    price: competitorPrice, currency,
  }) : {
    competitorSource: "manual", competitorCheckedAt: null, competitorCached: null,
    competitorCurrency: currency, competitorCurrencyConfirmed: true,
    competitorVariantTitle: null, shopifyVariantId: variantId,
  };
  if (!evidence) return fail("The retrieved quote expired or no longer matches. Check again or enter and verify the price manually.");

  // Read from the authenticated shop, not from the browser. Refuse a changed
  // first variant, currency or Shopify price until the merchant refreshes.
  let result;
  try {
    const response = await admin.graphql(`
      #graphql
      query PriceFinderValidateComparison($id: ID!) {
        shop { currencyCode }
        product(id: $id) { id title variants(first: 1) { nodes { id price } } }
      }`, { variables: { id: productId } });
    result = await response.json();
    if (!response.ok || result.errors?.length) throw new Error("Shopify read failed");
  } catch { return fail("Could not verify the Shopify price. Please refresh and try again.", 502); }
  const product = result.data?.product;
  const variant = product?.variants?.nodes?.[0];
  if (product?.id !== productId || variant?.id !== variantId ||
      result.data?.shop?.currencyCode !== currency || variant?.price == null ||
      Number(variant.price) !== shopifyPrice || typeof product.title !== "string") {
    return fail("Shopify product, variant, currency or price changed. Refresh the app before saving.", 409);
  }
  const data = {
    productTitle: product.title, shopifyPrice, competitorPrice, competitorUrl, ...evidence,
  };
  const comparison = await db.priceComparison.upsert({
    where: { shop_productId: { shop: session.shop, productId } },
    update: data,
    create: { shop: session.shop, productId, ...data },
    select: comparisonSelect,
  });
  return reply({ success: true, productId, message: "Comparison saved.", comparison: comparisonView(comparison) });
}
