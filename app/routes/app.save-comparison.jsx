import db from "../db.server";
import { authenticate } from "../shopify.server";
import { saveComparison } from "../save-comparison.server";

export async function action({ request }) {
  return saveComparison({ request, db, authenticate });
}
