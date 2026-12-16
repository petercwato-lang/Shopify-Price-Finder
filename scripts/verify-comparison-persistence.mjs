/* eslint-env node */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PrismaClient } from "@prisma/client";
import { saveComparison } from "../app/save-comparison.server.js";
import { loadCataloguePage } from "../app/catalogue.server.js";

const shopA = "price-finder-test-a.myshopify.com";
const shopB = "price-finder-test-b.myshopify.com";
const productId = "gid://shopify/Product/123";
const values = {
  productId, productTitle: "Fictional test chair", shopifyPrice: "99",
  competitorPrice: "89.95", competitorUrl: "https://competitor.example/products/chair",
};
const mockAuth = { admin: async (request) => {
  const token = request.headers.get("authorization");
  if (token === "Bearer test-a") return {session: {shop: shopA}};
  if (token === "Bearer test-b") return {session: {shop: shopB}};
  throw new Response("Unauthorized", {status: 401});
}};
const mockAdmin = {graphql: async () => Response.json({data: {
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
  return saveComparison({db, authenticate: mockAuth, request: new Request("https://app.example/app/save-comparison", {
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
    cpSync("prisma/migrations", join(dir, "migrations"), {recursive: true});
    const migration = spawnSync(process.execPath, [
      resolve("node_modules/prisma/build/index.js"), "migrate", "deploy", "--schema", schema,
    ], {stdio: "inherit"});
    assert.equal(migration.status, 0, "Test DB migrations failed");

    db = new PrismaClient({datasourceUrl: dbUrl});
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
    const updated = await run(db, "test-a", {competitorPrice: "87.25"});
    assert.equal(updated.status, 200);
    const other = await run(db, "test-b", {competitorPrice: "75", shop: shopA});
    assert.equal(other.status, 200);
    assert.equal(await db.priceComparison.count(), 2);

    await db.$disconnect();
    db = null;
    const reopened = spawnSync(process.execPath, [process.argv[1], "--read-back", dbUrl], {stdio: "inherit"});
    assert.equal(reopened.status, 0, "Read-back after process restart failed");
    console.log("PASS: authenticated save, update, rejection of invalid input and shop-scoped reload.");
  } finally {
    if (db) await db.$disconnect();
    rmSync(dir, {recursive: true, force: true});
  }
}
