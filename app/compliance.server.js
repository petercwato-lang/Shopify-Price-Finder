// Keep this handler independent of an installed session: Shopify may send
// privacy webhooks after uninstall. Authenticate before touching any data.
export async function handleComplianceWebhook({ request, authenticate, db, clearShopSnapshots }) {
  if (request.method !== "POST") return new Response(null, { status: 405 });
  const { topic, shop, payload } = await authenticate.webhook(request);

  // Require the signed body to agree with the authenticated Shopify shop.
  if (typeof shop !== "string" ||
      !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.myshopify\.com$/.test(shop) ||
      payload?.shop_domain !== shop) {
    return new Response(null, { status: 400 });
  }

  switch (topic) {
    case "CUSTOMERS_DATA_REQUEST":
    case "CUSTOMERS_REDACT":
      // Price Finder reads catalogues only; it does not access or store
      // Shopify customer/order records. Do not persist or log the payload.
      break;
    case "SHOP_REDACT":
      // Both tables are scoped by shop. Delete atomically; repeated
      // deliveries are safe and failures propagate for Shopify to retry.
      await db.$transaction([
        db.priceComparison.deleteMany({ where: { shop } }),
        db.session.deleteMany({ where: { shop } }),
      ]);
      clearShopSnapshots(shop);
      break;
    default:
      return new Response(null, { status: 404 });
  }

  return new Response(null, { status: 200 });
}
