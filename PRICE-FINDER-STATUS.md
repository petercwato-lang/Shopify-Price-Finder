# Shopify Price Finder — build status
Updated 13 December 2026 (Australia/Melbourne)

## Testable development milestone
- [x] Shopify embedded dashboard, live products and first-variant price (previous dev-store verification).
- [x] Manual price entry, dollar and percentage price differences, current-page product search.
- [x] Catalogue cursor pagination: bounded pages of 50, shop currency, visible first variant; comparisons queried only for page IDs.
- [x] Frank's competitor extractor reviewed and adapted: Shopify product JSON, simple WooCommerce Store API, single Product JSON-LD offer, product meta tags.
- [x] On-demand Check competitor price UI with quote preview, source, stock, sale information when known, manual use confirmation, currency mismatch protection.
- [x] Authenticated JSON POST using an App Bridge ID token, separate from save route; does not change Shopify or database.
- [x] Resource constraints: public HTTPS DNS names only, validated and pinned public IPv4 connection, independently checked redirects, 8s total outbound deadline, 2 MiB shared response budget, max 4 outbound requests, at most 3 simultaneous checks per process and 1 per shop. No new dependencies or paid services.
- [x] Local Node unit tests (24): extractor parsers, mock transport bounds/security, and catalogue loader. Run npm test.
- [ ] Full React Router build and live embedded development store acceptance test (not yet verified).
- [ ] Existing Save comparison 400 Bad Request: intentionally deferred; no schema or save action changes.

## Dev-store acceptance checklist
1. Pull current main and run npm test and npm run build. Start npm run dev (stop previous dev processes first).
2. Confirm existing test product prices load. The dashboard shows product variant if applicable and shop currency.
3. Paste a known public HTTPS retailer product link. Click Check competitor price. Verify price, product title, variant, stock and currency against the retailer itself. Click Use this price (verify unknown currency first); check dollar/percentage difference.
4. Try a second link with no supported price, a different currency, and a private/non-HTTPS URL. No quote should be applied automatically.
5. Check Previous/Next on a catalogue with more than 50 products. Manual search only filters the loaded page; changing pages discards unsaved inputs.
6. Do not rely on Save comparison until the known 400 is fixed and persistence verified across reload/restart.

## Before paid launch
- Diagnose and repair save request authentication, verify per-shop isolation and persist comparison after restart.
- Implement variant-specific and multiple competitors with a migration and tests; no existing comparisons should be lost.
- Add full-catalogue search, automatic product matches, monitoring and price/stock change history and alerts.
- Confirm permissions, per-shop usage quotas/rate limits, abuse protections, network egress allow policy and privacy/deletion webhooks; security review before exposing arbitrary-URL checks to public merchants.
- Test a range of real Australian competitors (respect retailer terms and crawler limits). Script-only or bot-blocked websites fall back to manual pricing; HTTPS and public IPv4 support only; unknown currencies require merchant verification; no conversion or repricing. Price check uses public structured data, not a guarantee of displayed/cart price.
- Choose production hosting and durable storage after measuring load; SQLite dev database is not a production multi-instance storage strategy. Keep OPF separate.
- Build subscription/billing, privacy policy, listing, review and release. Do not publish or bill yet.

## Ownership
Larry: GitHub integration, review, app/test fixes. Frank: independent extraction and matching research. Peter: product priorities, development-store acceptance and launch approval.
Source proposal: Frank, Competitor price extractor proposal for Larry.zip (7 December 2026). Reworked transport, parser, tests and UI integration; do not merge the raw proposal.
