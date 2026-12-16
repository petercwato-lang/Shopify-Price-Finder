// Shared, serialisable fields; null evidence means an older record without recorded provenance.
export const comparisonSelect = {
  productId: true, competitorPrice: true, competitorUrl: true, updatedAt: true,
  competitorSource: true, competitorCheckedAt: true, competitorCached: true,
  competitorCurrency: true, competitorCurrencyConfirmed: true,
  competitorVariantTitle: true, shopifyVariantId: true,
};

export function comparisonView(row) {
  return Object.fromEntries(Object.keys(comparisonSelect).filter(k => k !== "productId").map(k => [k, row[k] ?? null]));
}

export function comparisonIsVerified({ comparison, currency, variantId }) {
  return Boolean(comparison?.competitorSource && comparison.competitorCurrency === currency &&
    variantId && comparison.shopifyVariantId === variantId);
}
