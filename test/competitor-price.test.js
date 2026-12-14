import { Buffer } from "node:buffer";
import assert from "node:assert/strict";
import test from "node:test";
import { validateUrl, publicIPv4, pinnedLookup, parsePrice, availabilityFrom,
  parseShopifyJson, parseWooJson, parseJsonLd, parseMeta, extractCompetitorPrice,
  createHostCooldown, retryAtFromHeader } from "../app/competitor-price.server.js";

const url = "https://retailer.example/products/chair";
const resolver = async () => [{ address: "93.184.215.14", family: 4 }];
const json = (obj) => JSON.stringify(obj);
const html = (obj) => '<script type="application/ld+json">' + json(obj) + '</script>';
const data = (offers) => ({ "@type": "Product", name: "Chair", offers });
const offer = { price: "89.95", priceCurrency: "AUD", availability: "https://schema.org/InStock" };

test("strict prices reject negatives, ranges, formatted text and nonfinite numbers", () => {
  for (const bad of ["-8", "$8", "8–10", "8 to 10", "8,50", "", null, Infinity, "Infinity", "1e5"]) assert.equal(parsePrice(bad), null);
  assert.equal(parsePrice("1,299.00"), 1299);
  assert.equal(parsePrice(0), 0);
  assert.equal(parsePrice("89.95"), 89.95);
});
test("unknown and unavailable stock not confused with available", () => {
  assert.equal(availabilityFrom("Unavailable"), "out_of_stock");
  assert.equal(availabilityFrom("https://schema.org/InStock"), "in_stock");
  assert.equal(availabilityFrom("https://schema.org/PreOrder"), "preorder");
  assert.equal(availabilityFrom("not available"), "unknown");
});
test("URL blocks non-HTTPS, credentials, private/literal IPs, special hosts and nonstandard ports", () => {
  for (const bad of ["http://example.com", "javascript:alert(1)", "https://user:pass@example.com", "https://127.0.0.1/", "https://[::ffff:127.0.0.1]/", "https://localhost./", "https://service.internal/", "https://example.com:8443/", "https://2130706433/"]) {
    assert.throws(() => validateUrl(bad));
  }
  assert.equal(validateUrl("retailer.example/chair#foo").href, "https://retailer.example/chair");
});
test("IPv4 classifier rejects private, metadata, CGNAT, multicast, mapped and reserved addresses", () => {
  for (const ip of ["0.0.0.0","10.1.1.1","127.0.0.1","169.254.169.254","172.31.0.1","192.168.0.1","100.64.0.1","192.0.2.1","198.18.0.1","203.0.113.1","224.0.0.1","240.0.0.1","::ffff:127.0.0.1","::1"]) assert.equal(publicIPv4(ip),false,ip);
  assert.equal(publicIPv4("93.184.215.14"), true);
});
test("pinned lookup returns only the already validated address", () => {
  const lookup = pinnedLookup("93.184.215.14");
  lookup("different.example", {}, (err, ip, family) => { assert.equal(err,null); assert.equal(ip,"93.184.215.14"); assert.equal(family,4); });
  lookup("different.example", { all:true }, (err, addresses) => assert.deepEqual(addresses,[{address:"93.184.215.14",family:4}]));
  assert.throws(() => pinnedLookup("10.0.0.1"));
});
test("mixed public/private DNS results fail before any outbound request", async () => {
  await assert.rejects(() => extractCompetitorPrice(url,{ resolve: async () => [{address:"93.184.215.14"},{address:"10.1.1.1"}], requestPage: async () => assert.fail("must not connect") }), { code:"BLOCKED_HOST" });
});
test("redirect is independently checked before connection", async () => {
  let calls=0;
  await assert.rejects(() => extractCompetitorPrice(url, {resolve:resolver, requestPage: async () => {calls++; return {status:302,location:"https://127.0.0.1/"}}}),{code:"BLOCKED_HOST"});
  assert.equal(calls,1);
});
test("Shopify respects selected variant and minor units; currency unknown stays unknown", () => {
  const payload=json({title:"Chair",variants:[{id:1,price:9900,available:true},{id:2,price:8995,compare_at_price:12000,available:false}]});
  assert.throws(() => parseShopifyJson(payload,url), {code:"AMBIGUOUS_PRICE"});
  const r=parseShopifyJson(payload,url+"?variant=2");
  assert.equal(r.price,89.95); assert.equal(r.compareAtPrice,120); assert.equal(r.availability,"out_of_stock"); assert.equal(r.currency,null);
  assert.throws(() => parseShopifyJson(payload,url+"?variant=3"),{code:"AMBIGUOUS_PRICE"});
});
test("Shopify null price never becomes zero",()=>assert.equal(parseShopifyJson(json({variants:[{price:null}]}),url),null));
test("Woo simple exact slug, currency, minor units and availability", () => {
  const p={slug:"chair",type:"simple",name:"Chair",is_in_stock:false,prices:{price:"8950",regular_price:"10000",currency_minor_unit:2,currency_code:"AUD"}};
  const r=parseWooJson(json([p]),url,"chair");
  assert.equal(r.price,89.5); assert.equal(r.currency,"AUD"); assert.equal(r.compareAtPrice,100); assert.equal(r.availability,"out_of_stock");
  assert.equal(parseWooJson(json([p]),url,"wrong"),null);
  assert.throws(()=>parseWooJson(json([{...p,type:"variable"}]),url,"chair"),{code:"AMBIGUOUS_PRICE"});
});
test("JSON-LD graph retrieves exact single offer",()=>{
  const r=parseJsonLd(html({"@graph":[{"@type":"WebPage"},data(offer)]}),url);
  assert.equal(r.price,89.95);assert.equal(r.currency,"AUD");assert.equal(r.availability,"in_stock");
});
test("JSON-LD range and multiple distinct offers/products are not presented as exact sale prices",()=>{
  for (const x of [data({lowPrice:"8",highPrice:"10"}),data([offer,{...offer,price:"99"}]),[data(offer),data(offer)]]) assert.throws(()=>parseJsonLd(html(x),url),{code:"AMBIGUOUS_PRICE"});
});
test("JSON-LD does not label an aggregate high price as a regular price",()=>{
  assert.equal(parseJsonLd(html(data({lowPrice:"8",highPrice:"8",priceCurrency:"AUD"})),url).compareAtPrice,null);
});
test("product meta fallback supports attribute order",()=>{
  const r=parseMeta('<meta content="42.22" property="product:price:amount"><meta property="product:price:currency" content="AUD">',url);
  assert.equal(r.price,42.22); assert.equal(r.currency,"AUD");
});
test("platform endpoint falls back to HTML after HTTP failure",async()=>{
  const seen=[];
  const r=await extractCompetitorPrice(url,{resolve:resolver,requestPage:async (u,ip)=>{
    seen.push(u.pathname);assert.equal(ip,"93.184.215.14");
    return u.pathname.endsWith(".js")?{status:404}:{status:200,text:html(data(offer))};
  }});
  assert.deepEqual(seen,["/products/chair.js","/products/chair"]);assert.equal(r.price,89.95);
});
test("no price fails closed",async()=>{
  await assert.rejects(()=>extractCompetitorPrice("https://retailer.example/item",{resolve:resolver,requestPage:async()=>({status:200,text:"<h1>Call us</h1>"})}),{code:"NO_PRICE_FOUND"});
});
test("size failure never triggers another request",async()=>{
  let calls=0;
  await assert.rejects(()=>extractCompetitorPrice(url,{resolve:resolver,requestPage:async()=>{calls++;const e=new Error("too big");e.code="TOO_LARGE";throw e;}}),{code:"TOO_LARGE"});
  assert.equal(calls,1);
});
test("redirect limit prevents unbounded requests",async()=>{
  let calls=0;
  await assert.rejects(()=>extractCompetitorPrice("https://retailer.example/item",{resolve:resolver,requestPage:async()=>{calls++;return {status:302,location:"/item"}}}),{code:"LIMIT"});
  assert.equal(calls,3);
});

test("real transport streams with a hard shared byte budget and pins connection options", async()=>{
  const { requestPage } = await import("../app/competitor-price.server.js");
  const { EventEmitter } = await import("node:events");
  const fakeRequest = (_url, options, respond) => {
    assert.equal(options.agent,false);
    assert.equal(options.family,4);
    options.lookup("retailer.example",{},(_,ip)=>assert.equal(ip,"93.184.215.14"));
    const req=new EventEmitter();
    req.destroy=()=>{};
    req.end=()=>{
      const res=new EventEmitter();
      res.headers={"content-type":"text/html"};
      res.statusCode=200;
      res.destroy=()=>{};
      respond(res);
      res.emit("data",Buffer.from("abc"));
      res.emit("data",Buffer.from("def"));
      res.emit("end");
    };
    return req;
  };
  await assert.rejects(()=>requestPage(new URL(url),"93.184.215.14",{deadline:Date.now()+1000,bytes:5},fakeRequest),{code:"TOO_LARGE"});
  const budget={deadline:Date.now()+1000,bytes:10};
  const response=await requestPage(new URL(url),"93.184.215.14",budget,fakeRequest);
  assert.equal(response.text,"abcdef");assert.equal(budget.bytes,4);
});
test("real transport timeout closes the request",async()=>{
  const { requestPage } = await import("../app/competitor-price.server.js");
  const { EventEmitter } = await import("node:events");
  let destroyed=false;
  const fakeRequest=()=>{
    const req=new EventEmitter();
    req.end=()=>{};
    req.destroy=()=>{destroyed=true;};
    return req;
  };
  await assert.rejects(()=>requestPage(new URL(url),"93.184.215.14",{deadline:Date.now()+20,bytes:100},fakeRequest),{code:"TIMEOUT"});
  assert.equal(destroyed,true);
});


test("HTTP 429 stops all fallback requests", async () => {
  let calls = 0;
  await assert.rejects(() => extractCompetitorPrice(url, {resolve: resolver, cooldown: createHostCooldown(), requestPage: async () => {
    calls++;
    return {status: 429};
  }}), {code: "RATE_LIMITED"});
  assert.equal(calls, 1);
});
test("HTTP 429 is classified separately by the transport", async () => {
  const { requestPage } = await import("../app/competitor-price.server.js");
  const { EventEmitter } = await import("node:events");
  const fakeRequest = (_url, _options, respond) => {
    const req = new EventEmitter();
    req.destroy = () => {};
    req.end = () => {
      const res = new EventEmitter();
      res.statusCode = 429;
      res.headers = {};
      res.destroy = () => {};
      respond(res);
    };
    return req;
  };
  await assert.rejects(() => requestPage(new URL(url), "93.184.215.14", {deadline: Date.now()+1000, bytes: 100}, fakeRequest), {code: "RATE_LIMITED"});
});


test("known listing links fail without DNS or a retailer request", async () => {
  for (const link of ["https://retailer.example/", "https://retailer.example/collections/australia",
    "https://retailer.example/en-au/collections/all/tents", "https://retailer.example/search?q=chair"]) {
    await assert.rejects(() => extractCompetitorPrice(link, {
      resolve: async () => assert.fail("must not look up a listing"),
      requestPage: async () => assert.fail("must not request a listing"),
    }), {code: "PRODUCT_LINK_REQUIRED"});
  }
});

test("a direct product within a Shopify collection and query-based product links remain accepted", async () => {
  for (const link of ["https://retailer.example/collections/chairs/products/chair",
    "https://retailer.example/?product=123"]) {
    const quote = await extractCompetitorPrice(link, {
      resolve: resolver, cooldown: createHostCooldown(),
      requestPage: async (u) => u.pathname.endsWith(".js")
        ? {status: 404} : {status: 200, text: html(data(offer))},
    });
    assert.equal(quote.price, 89.95);
  }
});

test("redirect to a collection does not extract a product price", async () => {
  await assert.rejects(() => extractCompetitorPrice("https://retailer.example/item", {
    resolve: resolver, cooldown: createHostCooldown(), requestPage: async (u) =>
      u.pathname === "/item" ? {status: 302, location: "/collections/chairs"} : {status: 200, text: html(data(offer))},
  }), {code: "PRODUCT_LINK_REQUIRED"});
});

test("Retry-After seconds and HTTP dates are honored, with one-minute minimum", () => {
  const now = Date.parse("2026-12-15T00:00:00Z");
  assert.equal(retryAtFromHeader("120", now), now + 120000);
  assert.equal(retryAtFromHeader("Tue, 15 Dec 2026 00:05:00 GMT", now), now + 300000);
  for (const value of [undefined, "", "bad", "0", "-12", "1", "1.5", "Tue, 15 Dec 2026 00:00:01 GMT"]) {
    assert.equal(retryAtFromHeader(value, now), now + 60000);
  }
});

test("429 puts a retailer hostname on cooldown, suppressing further checks without DNS", async () => {
  let now = Date.now();
  let dnsCalls = 0;
  let requests = 0;
  const cooldown = createHostCooldown({now: () => now});
  const deps = {
    cooldown,
    resolve: async () => { dnsCalls++; return resolver(); },
    requestPage: async () => {
      requests++;
      return requests === 1 ? {status: 429, retryAfter: "120"} : {status: 200, text: html(data(offer))};
    },
  };
  let retryAt;
  await assert.rejects(() => extractCompetitorPrice(url, deps), (e) => {
    assert.equal(e.code, "RATE_LIMITED");
    assert.ok(e.retryAt >= now + 120000);
    retryAt = e.retryAt;
    return true;
  });
  await assert.rejects(() => extractCompetitorPrice("https://www.retailer.example/products/other-chair", deps),
    (e) => e.code === "RATE_LIMITED" && e.retryAt === retryAt);
  assert.equal(dnsCalls, 1);
  assert.equal(requests, 1);
  assert.equal((await extractCompetitorPrice("https://another.example/item", deps)).price, 89.95);
  now = retryAt + 1;
  assert.equal((await extractCompetitorPrice("https://retailer.example/item", deps)).price, 89.95);
  assert.equal(requests, 3);
});

test("cooldown is bounded and does not shorten existing retailer wait", () => {
  const cooldown = createHostCooldown({now: () => 100, maxHosts: 2});
  cooldown.record("a.example", 500);
  cooldown.record("a.example", 300);
  assert.throws(() => cooldown.check("a.example"), (e) => e.retryAt === 500);
  cooldown.record("b.example", 1000);
  cooldown.record("c.example", 1500);
  assert.doesNotThrow(() => cooldown.check("a.example"));
  assert.throws(() => cooldown.check("b.example"), {code: "RATE_LIMITED"});
  assert.throws(() => cooldown.check("c.example"), {code: "RATE_LIMITED"});
});
