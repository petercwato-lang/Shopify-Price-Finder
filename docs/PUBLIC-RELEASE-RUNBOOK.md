# Price Finder — public launch preparation
16 December 2026. Draft; no services purchased, production app created, billing plans activated, merchant installations invited or app submitted. Separate permission/interest requests sent to Collective partners; no approvals yet.

## Distribution and hosting
- Keep the current test app and its locally installed dev store intact. Create a separate production app record in Peter's organisation using the same repository. Link an explicit production configuration with Shopify CLI; verify app client ID, org, environment and URL before any deployment. Do not run the default deploy against the existing test app or its local configuration.
- Set a dedicated production HTTPS URL, valid OAuth callback URLs, read_products, no template metafield/metaobject definitions and three compliance subscriptions in the production configuration. Check that the resulting version targets the production record. Do not hardcode credentials.
- Public distribution (initial limited visibility) is the intended distribution. Confirm only on the production app when ready; distribution type is irreversible. Limited visibility still requires full review.
- Shopify's one-time App Store registration fee is US$19 per Partner account; check if already registered before payment. Peter must approve any new charge.
- Deploy the web server separately before deploying Shopify configuration. Isolate its service, database, credentials, logs and resource usage from OPF. Production requires persistent storage and backups. Current SQLite works only for a single instance with a durable mounted disk; free ephemeral hosting is not safe for saved comparisons or sessions. A managed PostgreSQL migration is a separate project if multiple instances are needed. Assess memory and load before selecting hosting. Do not provision any paid service without explicit approval.
- Run app security checks, review authentication/SSRF/egress policies, bound request body sizes and per-store daily quotas; gate automated fetches to approved sources before pilot. Check logs for unexpected data, avoid storing submitted URLs containing sensitive query parameters, and test restore/deletion from backup. No general unlimited competitor checks.

## Billing — implementation decision (not enabled)
Use Shopify App Pricing, not a parallel Stripe or manual charge flow. Shopify hosts the plans and approval, and the app must verify subscription entitlements against the Partner API activeSubscription query. For production:
1. Configure a single simple recurring plan or free pilot plan in the Partner Dashboard after Peter approves price, currency, trial, usage caps and cancellation terms. Do not promise unlimited checks or set a fee before testing cost to serve.
2. Create a least-privilege Partner API client with Manage apps; store token in the dedicated production host secret store. The Partner ID is from Partner Dashboard (not Dev Dashboard organisation ID). Never ask Peter to put a token in chat or GitHub.
3. Resolve the authenticated merchant shop ID server-side via Admin GraphQL; never trust shop ID or plan_handle from browser. Query the fixed official Partner API endpoint with app ID + authenticated shop ID. No subscription = show hosted Shopify plan selection; outage or invalid response = retryable unavailable, never assume paid. Gate both catalogue and direct save/check actions. Confirm ongoing access until the real paid cycle ends. Don't gate Shopify App Pricing on currentAppInstallation.activeSubscriptions or URL parameters.
4. Verify subscribe, decline, free trial, cancel, upgrade/downgrade and outage with development-store test pricing (no real charge). Exclude privacy webhooks from billing gates.
5. Only enable paid production plans after review and acceptance. No invoices or actual test payments now.

## Draft listing — intentionally limited to supported functionality
**Proposed name:** Price Finder — confirm name availability and compliance during listing creation.
**Subtitle:** Compare product prices and review matching quotes before changing your pricing.
**Description:** View your store's product catalogue and enter a comparison price and product link. When a supported and permitted source is available, request a price quote, review the currency and product variant, and apply it to the comparison. Save comparisons with source evidence and see the difference in money and percentage. If an automated check fails or a site limits access, enter a manually verified price. Product-price comparisons exclude shipping and checkout charges. Price Finder never automatically changes store prices. Automated retrieval is not supported on every retailer, and cached quotes may be outdated.
**Feature bullets:** Catalogue price comparisons; direct-link quote requests for supported sources; manual entry; saved price-source and retrieval details; dollar and percentage differences.
**Assets needed:** 1200×1200 original app icon, distinct actual screenshots of the tested dashboard, quote and source evidence, failed check/manual recovery, and save/reload. Record a genuine screencast of clean install, grant, check, review, save and reload; never show private email addresses, internal URLs, tokens or live customer data. No invented testimonials, performance guarantees or partner endorsements.
**Public privacy/support URLs:** pending. Draft policy needs actual legal entity/contact, host, data retention, security, sources, deletion and support process verified before publication. Price Finder reads product catalogue prices, does not request customer/order access, and stores shop-scoped comparisons and auth sessions. User-submitted links and public quotes are processed; disclose caching and deletion. No claim of legal compliance just because webhooks pass. Provide active support email and emergency contact in partner settings, no unsupported availability promises.

## Acceptance matrix
A. On a fresh second development store (not original Wato's or existing test store): install, OAuth grant, view catalogue; save mutually distinct comparisons; no cross-store URL, price, quote or session leak; uninstall, reinstall, verify clean access and actual shop/redact behavior via synthetic test (never deliberately erase original test store).
B. Original HP: backup local Prisma database; pull tested main; restart with npm run dev:local; apply migration; verify saved legacy comparison remains and is clearly unverified; retrieve known Wato own-store reference and confirm same variant/pack/currency; save, refresh, restart, verify original timestamp, source and cache label remain.
C. Independent candidate: Mr Swagman Biker Swag; no automated check until explicit permission and approved source. A read-only permission request was sent to Mr Swagman's public contact on 16 Dec. Compare equivalent product/variant/pack in AUD, verify price from the product page and evidence; one polite automated request; no fallback on denial. Use synthetic tests for missing price, 429, wrong currency, ambiguity and cached state. No repeated blocked requests.
D. Production: app host healthy, HTTPS auth callback correct, actual review webhooks registered and authenticated, invalid HMAC 401, shop-specific deletion, database backup + restore, allowed source, request limits, no secret exposure, billing test state, support URLs. Verify UI mobile and desktop. Review with real data on separate test store.
E. Submit after green acceptance and Peter's approval. Invite 3–5 merchants only after review, limited visibility listing and all pilot blockers pass; record successful quotes, incorrect match reports, historical/cache use, 429s, failures, and support requests. Zero unresolved tenant leaks or failed checks reported as successful before broader listing visibility.

Official references:
- https://shopify.dev/docs/apps/launch/deployment
- https://shopify.dev/docs/apps/launch/distribution
- https://shopify.dev/docs/apps/launch/distribution/revenue-share
- https://shopify.dev/docs/apps/launch/shopify-app-store/app-store-requirements
- https://shopify.dev/docs/apps/launch/app-store-review/submit-app-for-review
- https://shopify.dev/docs/apps/launch/billing/shopify-app-pricing
- https://shopify.dev/docs/api/partner/latest
- https://shopify.dev/docs/apps/build/compliance/privacy-law-compliance
