import db from "../db.server";
import { authenticate } from "../shopify.server";
import { saveComparison } from "../save-comparison.server";

export async function action({ request }) {
  // eslint-disable-next-line no-undef
  return saveComparison({ request, db, authenticate, quoteSecret: process.env.SHOPIFY_API_SECRET });
}
