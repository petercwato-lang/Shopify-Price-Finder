import assert from "node:assert/strict";
import test from "node:test";
import { comparisonSelect } from "../app/comparison-evidence.js";
import { loadCataloguePage } from "../app/catalogue.server.js";
const shop = "test.myshopify.com";
function fixture() {
  let variables, where, select;
  const data = {
    shop: { currencyCode: "AUD" },
    products: {
      nodes: [
        { id:"gid://shopify/Product/1", title:"Chair", variants:{nodes:[{id:"gid://shopify/ProductVariant/12",title:"Blue",price:"99.00"}]} },
        { id:"gid://shopify/Product/2", title:"No price", variants:{nodes:[]} }
      ],
      pageInfo:{hasNextPage:true,hasPreviousPage:false,startCursor:"abc",endCursor:"def"}
    },
  };
  const admin = {graphql:async(_query,options)=>{variables=options.variables;return Response.json({data});}};
  const db={priceComparison:{findMany:async(opts)=>{where=opts.where;select=opts.select;return [{productId:data.products.nodes[0].id,competitorPrice:89,competitorUrl:"https://retailer.example/chair",updatedAt:"test"}];}}};
  return { admin, db, data, get variables(){return variables}, get where(){return where}, get select(){return select} };
}
test("first catalogue page is limited to 50; comparisons query uses shop plus loaded product IDs",async()=>{
  const f=fixture();
  const page=await loadCataloguePage({admin:f.admin,db:f.db,shop,url:"https://app.example/app"});
  assert.deepEqual(f.variables,{first:50,after:null,last:null,before:null});
  assert.deepEqual(f.where,{shop,productId:{in:f.data.products.nodes.map(p=>p.id)}});
  assert.deepEqual(f.select,comparisonSelect);
  assert.equal(page.products[0].variantId,"gid://shopify/ProductVariant/12");
  assert.equal(page.comparisons[f.data.products.nodes[0].id].competitorSource,null);
  assert.equal(page.products[0].price,99);assert.equal(page.products[0].variantTitle,"Blue");assert.equal(page.products[1].price,null);
  assert.equal(page.currency,"AUD");assert.equal(page.pageInfo.endCursor,"def");
  assert.equal(page.comparisons[f.data.products.nodes[0].id].competitorPrice,89);
});
test("forward and backward cursor queries never load more than one page",async()=>{
  const f=fixture();
  await loadCataloguePage({admin:f.admin,db:f.db,shop,url:"https://app.example/app?after=def"});
  assert.deepEqual(f.variables,{first:50,after:"def",last:null,before:null});
  await loadCataloguePage({admin:f.admin,db:f.db,shop,url:"https://app.example/app?before=abc"});
  assert.deepEqual(f.variables,{first:null,after:null,last:50,before:"abc"});
});
test("GraphQL failure is not treated as an empty catalogue",async()=>{
  const f=fixture();f.admin.graphql=async()=>Response.json({errors:[{message:"THROTTLED"}]});
  await assert.rejects(()=>loadCataloguePage({admin:f.admin,db:f.db,shop,url:"https://app.example/app"}),e=>e.status===502);
});
test("overlong cursors are rejected before the GraphQL call",async()=>{
  const f=fixture();f.admin.graphql=async()=>assert.fail("no query expected");
  await assert.rejects(()=>loadCataloguePage({admin:f.admin,db:f.db,shop,url:"https://app.example/app?after="+ "x".repeat(2049)}),e=>e.status===400);
});
