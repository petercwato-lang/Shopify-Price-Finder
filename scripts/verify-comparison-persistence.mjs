/* eslint-env node */
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import "@shopify/shopify-app-react-router/adapters/node";
import { shopifyApp, AppDistribution, ApiVersion } from "@shopify/shopify-app-react-router/server";
import { PrismaSessionStorage } from "@shopify/shopify-app-session-storage-prisma";
import { handleComplianceWebhook } from "../app/compliance.server.js";
import { spawnSync } from "node:child_process";
import { cpSync, copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PrismaClient } from "@prisma/client";
import { signQuoteReceipt } from "../app/quote-receipt.server.js";
import { saveComparison } from "../app/save-comparison.server.js";
import { loadCataloguePage } from "../app/catalogue.server.js";

const shopA = "price-finder-test-a.myshopify.com";
const shopB = "price-finder-test-b.myshopify.com";
const productId = "gid://shopify/Product/123";
const variantId = "gid://shopify/ProductVariant/123";
const quoteSecret = "synthetic-quote-secret-ci";
const values = {
  productId, variantId, currency: "AUD", matchConfirmed: "yes", productTitle: "Fictional test chair", shopifyPrice: "99",
  competitorPrice: "89.95", competitorUrl: "https://competitor.example/products/chair",
};
const mockAuth = { admin: async (request) => {
  const token = request.headers.get("authorization");
  if (token === "Bearer test-a") return {session: {shop: shopA}, admin: mockAdmin};
  if (token === "Bearer test-b") return {session: {shop: shopB}, admin: mockAdmin};
  throw new Response("Unauthorized", {status: 401});
}};
const mockAdmin = {graphql: async (_query, opts) => Response.json({data: {
  product: opts?.variables?.id === productId ? {id: productId, title: values.productTitle, variants: {nodes: [{id: variantId, price: "99"}]}} : null,
  shop: {currencyCode: "AUD"}, products: {
    nodes: [{id: productId, title: values.productTitle, variants: {nodes: [
      {id: "gid://shopify/ProductVariant/123", title: "Default Title", price: "99"},
    ]}}],
    pageInfo: {hasNextPage: false, hasPreviousPage: false},
  },
}})};

const run = async (db, token, fields = {}, method = "POST") => {
  const body = new FormData();
  for (const [key, value] of Object.entries({...values, ...fields})) body.set(key, value);
  return saveComparison({db, authenticate: mockAuth, quoteSecret, request: new Request("https://app.example/app/save-comparison", {
    method, headers: {authorization: "Bearer " + token}, ...(method === "POST" ? {body} : {}),
  })});
};

// This child process uses a brand-new Prisma client and independently reads
// the disk database through the dashboard catalogue loader.
if (process.argv[2] === "--read-back") {
  const db = new PrismaClient({datasourceUrl: process.argv[3]});
  try {
    const a = await loadCataloguePage({db, admin: mockAdmin, shop: shopA, url: "https://app.example/app"});
    const b = await loadCataloguePage({db, admin: mockAdmin, shop: shopB, url: "https://app.example/app"});
    assert.equal(a.comparisons[productId].competitorPrice, 87.25);
    assert.equal(b.comparisons[productId].competitorPrice, 75);
    assert.equal(a.comparisons[productId].competitorUrl, "https://competitor.example/products/chair");
    assert.equal(a.comparisons[productId].competitorSource, "Shopify product JSON");
    assert.equal(a.comparisons[productId].competitorCached, true);
    assert.ok(a.comparisons[productId].competitorCheckedAt);
    assert.equal(b.comparisons[productId].competitorSource, "manual");
    assert.equal(b.comparisons[productId].competitorCheckedAt, null);
    assert.equal(await db.priceComparison.count(), 2);
    console.log("PASS: fresh-process database persistence and authenticated shop isolation.");
  } finally { await db.$disconnect(); }
} else {
  const dir = mkdtempSync(join(tmpdir(), "price-finder-save-test-"));
  const schema = join(dir, "schema.prisma");
  const dbUrl = "file:" + join(dir, "dev.sqlite").replaceAll("\\", "/");
  let db;
  try {
    copyFileSync("prisma/schema.prisma", schema);
    const newMigration = "20261216160000_add_comparison_provenance";
    cpSync("prisma/migrations", join(dir, "migrations"), {recursive: true, filter: source => !source.includes(newMigration)});
    const migrate = () => spawnSync(process.execPath, [
      resolve("node_modules/prisma/build/index.js"), "migrate", "deploy", "--schema", schema,
    ], {stdio: "inherit"});
    assert.equal(migrate().status, 0, "Old DB migrations failed");
    db = new PrismaClient({datasourceUrl: dbUrl});
    await db.$executeRaw`INSERT INTO PriceComparison
      (shop, productId, productTitle, shopifyPrice, competitorPrice, competitorurl, updatedAt)
      VALUES (${shopA}, ${productId}, 'Legacy chair', 99, 310, 'https://retailer.example/products/chair', CURRENT_TIMESTAMP)`;
    await db.$disconnect();
    db = null;
    cpSync(join("prisma/migrations", newMigration), join(dir, "migrations", newMigration), {recursive: true});
    assert.equal(migrate().status, 0, "Additive evidence migration failed");
    db = new PrismaClient({datasourceUrl: dbUrl});
    const legacy = await db.priceComparison.findUnique({where: {shop_productId: {shop: shopA, productId}}});
    assert.equal(legacy.competitorPrice, 310);
    assert.equal(legacy.competitorSource, null);
    assert.equal(legacy.competitorCheckedAt, null);
    await db.priceComparison.deleteMany({where: {shop: shopA}});
    console.log("PASS: additive migration retains legacy price and never invents source evidence.");
    await assert.rejects(() => run(db, "invalid"), (error) => error.status === 401);
    for (const fields of [
      {shopifyPrice: ""}, {shopifyPrice: "  "}, {competitorPrice: "  "},
      {competitorPrice: "-1"}, {competitorUrl: "https://user:password@competitor.example/product"},
    ]) assert.equal((await run(db, "test-a", fields)).status, 400);
    assert.equal(await db.priceComparison.count(), 0);
    assert.equal((await run(db, "test-a", {}, "GET")).status, 405);

    // The second shop cannot override A even if it supplies A's shop in the body.
    const saved = await run(db, "test-a");
    assert.equal(saved.status, 200);
    assert.equal((await saved.json()).comparison.competitorPrice, 89.95);
    const quote = {price: 87.25, url: values.competitorUrl, currency: "AUD", source: "Shopify product JSON",
      fetchedAt: new Date().toISOString(), cached: true};
    const quoteReceipt = signQuoteReceipt({secret: quoteSecret, shop: shopA, productId, variantId, quote});
    assert.equal((await run(db, "test-b", {competitorPrice: "87.25", quoteReceipt})).status, 400);
    assert.equal((await run(db, "test-a", {competitorPrice: "87.25", quoteReceipt, matchConfirmed: "no"})).status, 400);
    assert.equal((await run(db, "test-a", {competitorPrice: "87.25", quoteReceipt, shopifyPrice: "999"})).status, 409);
    const updated = await run(db, "test-a", {competitorPrice: "87.25", quoteReceipt});
    assert.equal(updated.status, 200);
    assert.equal((await updated.json()).comparison.competitorSource, "Shopify product JSON");
    const other = await run(db, "test-b", {competitorPrice: "75", shop: shopA});
    assert.equal(other.status, 200);
    assert.equal(await db.priceComparison.count(), 2);

    await db.$disconnect();
    db = null;
    const reopened = spawnSync(process.execPath, [process.argv[1], "--read-back", dbUrl], {stdio: "inherit"});
    assert.equal(reopened.status, 0, "Read-back after process restart failed");
    console.log("PASS: authenticated save, update, rejection of invalid input and shop-scoped reload.");

    // Test the real Shopify SDK against signed synthetic requests and the
    // same isolated temporary database. Never use live merchant credentials.
    db = new PrismaClient({datasourceUrl: dbUrl});
    const secret = "price-finder-ci-fake-webhook-secret";
    const shopify = shopifyApp({
      apiKey: "price-finder-ci-fake-key",
      apiSecretKey: secret,
      apiVersion: ApiVersion.July26,
      scopes: ["read_products"],
      appUrl: "https://app.example",
      authPathPrefix: "/auth",
      distribution: AppDistribution.AppStore,
      sessionStorage: new PrismaSessionStorage(db),
    });
    // No offline session for A: simulate a shop that already uninstalled.
    for (const shop of [shopA, shopB]) {
      await db.session.create({data: {
        id: "synthetic-" + shop, shop, state: "", accessToken: "synthetic-only",
      }});
    }
    const cleared = [];
    const send = async (topic, domain = shopA, valid = true) => {
      const body = JSON.stringify({shop_id: 123, shop_domain: domain});
      const signature = createHmac("sha256", valid ? secret : "wrong-secret").update(body).digest("base64");
      const request = new Request("https://app.example/webhooks/compliance", {
        method: "POST", body, headers: {
          "content-type": "application/json",
          "x-shopify-hmac-sha256": signature,
          "x-shopify-shop-domain": shopA,
          "x-shopify-topic": topic,
          "x-shopify-api-version": "2026-07",
          "x-shopify-webhook-id": "00000000-0000-4000-8000-000000000001",
          "x-shopify-event-id": "00000000-0000-4000-8000-000000000002",
        },
      });
      return handleComplianceWebhook({
        request, authenticate: shopify.authenticate, db,
        clearShopSnapshots: (shop) => cleared.push(shop),
      });
    };
    await assert.rejects(() => send("shop/redact", shopA, false), (error) => error.status === 401);
    assert.equal((await send("shop/redact", shopB)).status, 400);
    assert.equal((await send("customers/data_request")).status, 200);
    assert.equal((await send("customers/redact")).status, 200);
    assert.equal(await db.priceComparison.count(), 2);
    assert.equal(await db.session.count(), 2);
    assert.deepEqual(cleared, []);
    assert.equal((await send("shop/redact")).status, 200);
    assert.equal((await send("shop/redact")).status, 200);
    assert.equal(await db.priceComparison.count({where: {shop: shopA}}), 0);
    assert.equal(await db.session.count({where: {shop: shopA}}), 0);
    assert.equal(await db.priceComparison.count({where: {shop: shopB}}), 1);
    assert.equal(await db.session.count({where: {shop: shopB}}), 1);
    assert.deepEqual(cleared, [shopA, shopA]);
    console.log("PASS: real Shopify HMAC validation and repeatable, isolated privacy redaction.");

  } finally {
    if (db) await db.$disconnect();
    rmSync(dir, {recursive: true, force: true});
  }
}
