-- Add nullable evidence fields. Preserve every existing row without guessing provenance.
ALTER TABLE "PriceComparison" ADD COLUMN "competitorSource" TEXT;
ALTER TABLE "PriceComparison" ADD COLUMN "competitorCheckedAt" DATETIME;
ALTER TABLE "PriceComparison" ADD COLUMN "competitorCached" BOOLEAN;
ALTER TABLE "PriceComparison" ADD COLUMN "competitorCurrency" TEXT;
ALTER TABLE "PriceComparison" ADD COLUMN "competitorCurrencyConfirmed" BOOLEAN;
ALTER TABLE "PriceComparison" ADD COLUMN "competitorVariantTitle" TEXT;
ALTER TABLE "PriceComparison" ADD COLUMN "shopifyVariantId" TEXT;
