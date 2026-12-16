import { authenticate } from "../shopify.server";
import db from "../db.server";
import { handleComplianceWebhook } from "../compliance.server";
import { clearShopPriceSnapshots } from "../price-check.service.server";

export const action = ({ request }) => handleComplianceWebhook({
  request,
  authenticate,
  db,
  clearShopSnapshots: clearShopPriceSnapshots,
});
