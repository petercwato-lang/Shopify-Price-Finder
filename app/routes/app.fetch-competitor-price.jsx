import { Buffer } from "node:buffer";
import { authenticate } from "../shopify.server";
import { extractCompetitorPrice, PriceExtractionError } from "../competitor-price.server";

// Not a router form: standard same-origin authenticated JSON POST from App Bridge.
const reply = (data, status = 200) => Response.json(data, {
  status, headers: { "Cache-Control": "no-store" },
});
// Bound simultaneous lookups across this small dev process.
let active = 0;
const shops = new Set();

export async function action({ request }) {
  const { session } = await authenticate.admin(request);
  if (request.method !== "POST") return reply({ success: false, error: "Use POST." }, 405);
  if (!request.headers.get("content-type")?.startsWith("application/json")) {
    return reply({ success: false, error: "Invalid request format." }, 415);
  }
  if (Number(request.headers.get("content-length")) > 8192) {
    return reply({ success: false, error: "Link is too long." }, 413);
  }
  if (active >= 3 || shops.has(session.shop)) {
    return reply({ success: false, error: "Another price check is running. Try again shortly." }, 429);
  }
  active++;
  shops.add(session.shop);
  try {
    const reader = request.body?.getReader();
    if (!reader) return reply({ success: false, error: "Missing link." }, 400);
    const chunks = [];
    let size = 0;
    const bodyDeadline = Date.now() + 2000;
    let timer;
    try {
      while (true) {
        const { done, value } = await Promise.race([
          reader.read(),
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(new PriceExtractionError("TIMEOUT", "Request timed out.")), Math.max(0, bodyDeadline - Date.now()));
          }),
        ]);
        clearTimeout(timer);
        if (done) break;
        size += value.byteLength;
        if (size > 8192) {
          void reader.cancel().catch(() => {});
          return reply({ success: false, error: "Link is too long." }, 413);
        }
        chunks.push(value);
      }
    } catch (cause) {
      void reader.cancel().catch(() => {});
      throw cause;
    } finally {
      clearTimeout(timer);
    }
    let body;
    try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); }
    catch { return reply({ success: false, error: "Invalid request." }, 400); }
    if (typeof body?.url !== "string") return reply({ success: false, error: "Enter a competitor product link." }, 400);
    const result = await extractCompetitorPrice(body.url);
    return reply({ success: true, result });
  } catch (cause) {
    if (cause instanceof PriceExtractionError) return reply({ success: false, code: cause.code, error: cause.message });
    console.error("[price-check] Unexpected extraction error", cause?.name);
    return reply({ success: false, error: "Could not check that price. Enter it manually." }, 500);
  } finally {
    active--;
    shops.delete(session.shop);
  }
}
