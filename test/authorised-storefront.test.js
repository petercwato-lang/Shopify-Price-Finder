import { Buffer } from "node:buffer";
import assert from "node:assert/strict";
import test from "node:test";
import { EventEmitter } from "node:events";
import { createHostCooldown, requestPage, requestStorefrontProduct, extractCompetitorPrice } from "../app/competitor-price.server.js";
import { authorisedSources, findAuthorisedSource, extractAuthorisedStorefrontPrice, PRODUCT_PRICE_QUERY } from "../app/authorised-storefront.server.js";
import { createPriceCheckService } from "../app/price-check.service.server.js";

const tenant = "price-finder-test-store.myshopify.com";
const url = "https://watosoutdoorsupplies.com/products/biker-swag";
const source = authorisedSources(tenant, { NODE_ENV: "development" })[0];
const resolver = async () => [{ address:"93.184.215.14" }];
const first = { id:"gid://shopify/ProductVariant/123", title:"Default Title",
  price:{ amount:"319.30", currencyCode:"AUD" }, compareAtPrice:{amount:"350",currencyCode:"AUD"},
  availableForSale:true, currentlyNotInStock:false };
const payload = (nodes = [first], hasNextPage = false, country = "AU") => ({
  data:{product:{title:"Biker Swag",handle:"biker-swag",variants:{nodes,pageInfo:{hasNextPage}}}},
  extensions:{context:{country}},
});
const dependencies = (reply = payload()) => ({
  resolve: resolver, cooldown: createHostCooldown(),
  postPage: async () => ({status:200,text:JSON.stringify(reply)}),
});

test("pilot is restricted to the exact dev tenant; production has no default connection", () => {
  assert.equal(source.shopDomain, "a531d9-4.myshopify.com");
  assert.equal(source.currency, "AUD");
  assert.equal(authorisedSources(tenant,{NODE_ENV:"production"}).length,0);
  assert.equal(authorisedSources("other.myshopify.com",{NODE_ENV:"development"}).length,0);
  assert.equal(findAuthorisedSource(tenant,new URL(url),{NODE_ENV:"development"}),source);
  assert.equal(findAuthorisedSource(tenant,new URL("https://watosoutdoorsupplies.com.evil.example/products/biker-swag"),{NODE_ENV:"development"}),null);
});

test("explicit production configuration is tenant scoped and invalid or duplicate maps fail closed", () => {
  const env={NODE_ENV:"production", PRICE_FINDER_AUTHORISED_STOREFRONTS:JSON.stringify([source])};
  assert.equal(authorisedSources(tenant,env).length,1);
  assert.equal(authorisedSources("other.myshopify.com",env).length,0);
  for (const config of [[{...source,shopDomain:"127.0.0.1"}],[source,source],"{"]) {
    assert.throws(()=>authorisedSources(tenant,{PRICE_FINDER_AUTHORISED_STOREFRONTS:JSON.stringify(config)}),{code:"SOURCE_CONFIG_INVALID"});
  }
});

test("official API uses exact fixed shop endpoint, pinned IP, handle/country variables, AUD and original product URL", async()=>{
  let count=0;
  const result=await extractAuthorisedStorefrontPrice(url,source,{
    resolve:resolver,cooldown:createHostCooldown(),
    postPage:async(endpoint,ip,budget,body)=>{
      count++;
      assert.equal(endpoint.href,"https://a531d9-4.myshopify.com/api/2026-10/graphql.json");
      assert.equal(ip,"93.184.215.14");
      assert.equal(budget.bytes,256*1024);
      const request=JSON.parse(body);
      assert.equal(request.query,PRODUCT_PRICE_QUERY);
      assert.match(request.query,/^query /);
      assert.doesNotMatch(request.query,/mutation|customer|cart|checkout/i);
      assert.deepEqual(request.variables,{handle:"biker-swag",country:"AU"});
      return {status:200,text:JSON.stringify(payload())};
    },
  });
  assert.equal(count,1);
  assert.equal(result.price,319.30);
  assert.equal(result.compareAtPrice,350);
  assert.equal(result.currency,"AUD");
  assert.equal(result.availability,"in_stock");
  assert.equal(result.url,url);
  assert.match(result.source,/Authorised Shopify Storefront API/);
});

test("POST transport sends bounded JSON without any credential and does not change GET elsewhere", async()=>{
  const endpoint = new URL("https://a531d9-4.myshopify.com/api/2026-10/graphql.json");
  const body=JSON.stringify({query:PRODUCT_PRICE_QUERY,variables:{handle:"biker-swag",country:"AU"}});
  const fake=(_url, options, response)=>{
    assert.equal(options.method,"POST");
    assert.equal(options.headers["content-type"],"application/json");
    assert.equal(options.headers["content-length"],Buffer.byteLength(body));
    assert.equal(options.headers["x-shopify-storefront-access-token"],undefined);
    assert.equal(options.headers["shopify-storefront-private-token"],undefined);
    const req=new EventEmitter();
    req.destroy=()=>{};
    req.end=sent=>{
      assert.equal(sent,body);
      const res=new EventEmitter();res.statusCode=200;res.headers={"content-type":"application/json"};res.destroy=()=>{};
      response(res);res.emit("data",Buffer.from("{}"));res.emit("end");
    };
    return req;
  };
  const result=await requestPage(endpoint,"93.184.215.14",{deadline:Date.now()+1000,bytes:100},fake,body);
  assert.equal(result.text,"{}");
});

test("unapproved URLs, malformed variants, alternate market and wrong path cannot make POST", async()=>{
  const deps={resolve:async()=>assert.fail("unexpected DNS"),postPage:async()=>assert.fail("unexpected POST")};
  for (const [bad,code] of [
    ["https://evil.example/products/biker-swag","SOURCE_NOT_AUTHORISED"],
    [url+"?variant=abc","AMBIGUOUS_PRICE"],
    [url+"?variant=123&variant=456","AMBIGUOUS_PRICE"],
    [url+"?currency=USD","MARKET_UNVERIFIED"],
    [url.replace("/products/","/en-us/products/"),"PRODUCT_LINK_REQUIRED"],
    [url.replace("/products/","/collections/"),"PRODUCT_LINK_REQUIRED"],
  ]) await assert.rejects(()=>extractAuthorisedStorefrontPrice(bad,source,deps),{code});
  await assert.rejects(()=>requestStorefrontProduct("evil.example",PRODUCT_PRICE_QUERY,{},deps),{code:"SOURCE_CONFIG_INVALID"});
});

test("variant ambiguity fails closed; exact ID works and backorder not reported in stock", async()=>{
  const second={...first,id:"gid://shopify/ProductVariant/456",price:{amount:"330",currencyCode:"AUD"},currentlyNotInStock:true};
  await assert.rejects(()=>extractAuthorisedStorefrontPrice(url,source,dependencies(payload([first,second]))),{code:"AMBIGUOUS_PRICE"});
  const result=await extractAuthorisedStorefrontPrice(url+"?variant=456",source,dependencies(payload([first,second])));
  assert.equal(result.price,330);assert.equal(result.availability,"backorder");
  await assert.rejects(()=>extractAuthorisedStorefrontPrice(url,source,dependencies(payload([first],true))),{code:"AMBIGUOUS_PRICE"});
  await assert.rejects(()=>extractAuthorisedStorefrontPrice(url+"?variant=999",source,dependencies(payload([first]))),{code:"AMBIGUOUS_PRICE"});
});

test("missing product, unconfirmed context, wrong currency and GraphQL errors fail closed", async()=>{
  for (const [data,code] of [
    [{data:{product:null}},"NO_PRICE_FOUND"],
    [payload([first],false,"US"),"MARKET_UNVERIFIED"],
    [payload([{...first,price:{amount:"319.30",currencyCode:"USD"}}]),"CURRENCY_MISMATCH"],
    [{errors:[{extensions:{code:"ACCESS_DENIED"}}]},"STOREFRONT_API_ERROR"],
  ]) await assert.rejects(()=>extractAuthorisedStorefrontPrice(url,source,dependencies(data)),{code});
});

test("HTTP 429 from authorised endpoint respects Retry-After and no duplicate POST occurs", async()=>{
  let calls=0;const events=[];
  const deps={resolve:resolver,cooldown:createHostCooldown(),onRateLimit:e=>events.push(e),
    postPage:async()=>{calls++;return {status:429,retryAfter:"120"};}};
  const now=Date.now();
  for(let i=0;i<2;i++) await assert.rejects(()=>extractAuthorisedStorefrontPrice(url,source,deps),e=>e.code==="RATE_LIMITED" && e.retryAt>=now+120000);
  assert.equal(calls,1);assert.equal(events.length,1);
  assert.equal(events[0].stage,"authorised_storefront_graphql");
  assert.equal(events[0].status,429);
});

test("GraphQL THROTTLED inside HTTP 200 is cooled down and logged separately", async()=>{
  let calls=0;const events=[];
  const deps={resolve:resolver,cooldown:createHostCooldown(),onRateLimit:e=>events.push(e),
    postPage:async()=>{calls++;return {status:200,retryAfter:"120",text:JSON.stringify({errors:[{extensions:{code:"THROTTLED"}}]})};}};
  for(let i=0;i<2;i++) await assert.rejects(()=>extractAuthorisedStorefrontPrice(url,source,deps),{code:"RATE_LIMITED"});
  assert.equal(calls,1);assert.equal(events[0].status,200);assert.equal(events[0].event,"graphql_throttled");assert.ok(events[0].retryAfterSeconds>=119);assert.equal(events[0].retryAfterProvided,true);
});

test("redirect, 403 and 430 stop after one request and never redirect or use a public page", async()=>{
  for (const response of [{status:302,location:"https://evil.example/"},{status:403},{status:430}]) {
    let calls=0;
    await assert.rejects(()=>extractAuthorisedStorefrontPrice(url,source,{
      resolve:resolver,cooldown:createHostCooldown(),
      postPage:async()=>{calls++;return response;},
    }),{code:"ACCESS_RESTRICTED"});
    assert.equal(calls,1);
  }
  let calls=0;
  await assert.rejects(()=>extractCompetitorPrice(url,{
    resolve:resolver,cooldown:createHostCooldown(),requestPage:async()=>{calls++;return {status:403};},
  }),{code:"ACCESS_RESTRICTED"});
  assert.equal(calls,1);
});

test("source is chosen before request; authorized failure cannot trigger public extraction", async()=>{
  let authorised=0;
  const check=createPriceCheckService({
    selectSource:()=>source,extractAuthorised:async()=>{authorised++;return await extractAuthorisedStorefrontPrice(url,source,dependencies({errors:[{extensions:{code:"ACCESS_DENIED"}}]}));},
    extract:async()=>assert.fail("must not fall back"),
  });
  await assert.rejects(()=>check(tenant,url),{code:"STOREFRONT_API_ERROR"});
  assert.equal(authorised,1);
});

test("authorised and public snapshots are isolated by source and market", async()=>{
  let activeSource=source,clock=0;
  const check=createPriceCheckService({
    now:()=>clock,selectSource:()=>activeSource,
    extractAuthorised:async()=>({price:319.30,source:"authorised"}),
    extract:async()=>({price:310,source:"public"}),
  });
  assert.equal((await check(tenant,url)).source,"authorised");
  assert.equal((await check(tenant,url)).cached,true);
  activeSource=null;clock+=5000;
  const result=await check(tenant,url);
  assert.equal(result.source,"public");assert.equal(result.cached,false);
});
