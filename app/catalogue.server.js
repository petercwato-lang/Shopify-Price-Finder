// Load a bounded page of Shopify products and their shop-scoped saved comparisons.
export async function loadCataloguePage({ admin, db, shop, url }) {
  const params = new URL(url).searchParams;
  const after = params.get("after");
  const before = after ? null : params.get("before");
  if ((after?.length ?? 0) > 2048 || (before?.length ?? 0) > 2048) {
    throw new Response("Invalid catalogue cursor", { status: 400 });
  }
  const response = await admin.graphql(`
    #graphql
    query PriceFinderProducts($first: Int, $after: String, $last: Int, $before: String) {
      shop { currencyCode }
      products(first: $first, after: $after, last: $last, before: $before, sortKey: ID) {
        pageInfo { hasNextPage hasPreviousPage startCursor endCursor }
        nodes {
          id
          title
          variants(first: 1) {
            nodes {
              id
              title
              price
            }
          }
        }
      }
    }
  `, { variables: { first: before ? null : 50, after, last: before ? 50 : null, before } });

  const result = await response.json();
  if (!response.ok || result.errors?.length || !result.data?.products || !result.data?.shop?.currencyCode) {
    throw new Response("Could not load Shopify products. Please refresh and try again.", { status: 502 });
  }
  const currency = result.data.shop.currencyCode;
  const pageInfo = result.data.products.pageInfo;

  const products =
    result?.data?.products?.nodes?.map((product) => {
      const firstVariant = product.variants?.nodes?.[0];
      return {
        id: product.id,
        title: product.title,
        variantTitle: firstVariant?.title ?? null,
        price: firstVariant?.price != null && Number.isFinite(Number(firstVariant.price)) ? Number(firstVariant.price) : null,
      };
    }) || [];

  const savedComparisons = await db.priceComparison.findMany({
    where: { shop, productId: { in: products.map((product) => product.id) } },
    select: { productId: true, competitorPrice: true, competitorUrl: true, updatedAt: true },
  });

  const comparisons = {};
  for (const comparison of savedComparisons) {
    comparisons[comparison.productId] = {
      competitorPrice: comparison.competitorPrice,
      competitorUrl: comparison.competitorUrl,
      updatedAt: comparison.updatedAt,
    };
  }

  return { products, comparisons, currency, pageInfo };
}
