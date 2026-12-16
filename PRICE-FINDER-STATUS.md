# Shopify Price Finder — build status
Updated 16 December 2026 (Australia/Melbourne)

## Testable development milestone
- [x] Shopify embedded dashboard, live products and first-variant price (previous dev-store verification).
- [x] Manual price entry, dollar and percentage price differences, current-page product search.
- [x] Catalogue cursor pagination: bounded pages of 50, shop currency, visible first variant; comparisons queried only for page IDs.
- [x] Frank's competitor extractor reviewed and adapted: Shopify product JSON, simple WooCommerce Store API, single Product JSON-LD offer, product meta tags.
- [x] On-demand Check competitor price UI with quote preview, source, stock, sale information when known, manual use confirmation, currency mismatch protection.
- [x] Authenticated JSON POST using an App Bridge ID token, separate from save route; does not change Shopify or database.
- [x] Resource constraints: public HTTPS DNS names only, validated and pinned public IPv4 connection, independently checked redirects, 8s total outbound deadline, 2 MiB shared response budget, max 4 outbound requests, at most 3 simultaneous checks per process and 1 per shop. No new dependencies or paid services.
- [x] Live embedded store opened; merchant reported successful manual save and comparison remaining visible (15 Dec laptop session). App Bridge ID token now sent on save; schema unchanged. Restart persistence subsequently confirmed on 16 Dec; production shop isolation remains a release requirement.
- [x] Previous GitHub CI #87 passed (32 unit tests, Prisma, type checking, lint and full build).
- [x] Retailer HTTP 429 correctly distinguished from app busy; no fallback requests when rate-limited. Bounded per-process hostname cooldown, honoring Retry-After or waiting at least one minute by default; manual entry remains available. Obvious listing/collection URLs rejected before contacting the retailer.
- [x] Local Node unit tests (32), including cooldown, link validation and existing extractor safety, plus catalogue loader. Run npm test.
- [x] Live storefront smoke check #1 (16 Dec 2026): Wato’s Weisshorn navy folding chairs 2-pack extracted 98.87, regular 133.89, in stock, via Shopify product JSON; same displayed price and regular price on the public page. Currency not supplied by JSON; merchant still must verify. No affiliate or checkout requests. Run: https://github.com/petercwato-lang/Shopify-Price-Finder/actions/runs/49706289814. 
- [x] Live Collective match smoke check #1 (16 Dec 2026): actual extractor returned Wato’s 319.30 and Mr Swagman 310.00 for the matching Biker Swag, both in stock, 9.30 / 3% higher at Wato’s, excluding shipping. Public reference pages establish AUD; neither JSON response supplied currency, so the app must require merchant verification. Run: https://github.com/petercwato-lang/Shopify-Price-Finder/actions/runs/49706469561. 
- [x] Temporary SQLite integration test: actual save code with mocked authenticated shops, migration deploy, update, invalid request rejection, and independent fresh-process dashboard read-back passed. No live database writes. GitHub CI #89 passed all 32 unit tests, persistence / isolation test, Prisma, type checking, ESLint and build: https://github.com/petercwato-lang/Shopify-Price-Finder/actions/runs/49706469511. 
- [ ] Embedded automatic competitor extraction acceptance remains open. 16 Dec: Peter pulled main at 56843c6, opened the actual test store via `npm run dev:local`, switched the test store to AUD, created a draft Biker Swag at 319.30 AUD, and checked Mr Swagman’s equivalent item and then Wato’s. The embedded checker reported HTTP 429 for both; manual public-page inspection confirmed Mr Swagman 310.00 AUD. The same extractor’s GitHub smoke run 49706469561 had returned both prices successfully earlier. This is consistent with the laptop/server outbound request path being rate-limited, not an established cause or a Shopify Admin authentication failure. Do not retry during cooldown or circumvent retailer restrictions. Diagnose the exact failing upstream endpoint and environment; validate the embedded route with a permitted controlled fixture and pursue documented/authorized retailer data access if necessary.
- [x] Actual embedded dashboard recovered a previously saved comparison after today's dev-server startup. Peter manually saved the Biker Swag comparison at 310 AUD (319.30 shop price; 9.30 / 3% dearer) with the genuine partner URL and confirmed it persisted after a browser refresh (16 Dec). This verifies live authenticated saving and reload; Peter also stopped the server, pulled the PR #35 patch, restarted the test-store preview, and explicitly confirmed both the saved 310 AUD price and original Mr Swagman URL survived. Automated fresh-process SQLite persistence and two-shop isolation already passed.
- [x] Intentional dev-server restart acceptance: the saved Biker Swag price and URL survived.
- [ ] Independently verify production per-shop isolation and durable hosting before public release.

## HTTP 429 request-reduction patch
- 30-minute bounded in-process snapshot cache (256 successful quotes, exact normalized URL including variant/market, authenticated shop scope). The preview explicitly labels cached prices and shows original check time. No stale price is silently marked live.
- Shared per-input-host pacing: a single active check, with at least 5 seconds between completed checks and the next check; no waiting queue, repeated retry or additional HTTP request is triggered. Existing HTTP 429 cooldown and Retry-After protections still apply to actual upstream requests and redirects.
- Logs actual upstream 429s only: UTC timestamp, public destination hostname, endpoint category, HTTP status, whether Retry-After was present and the effective wait in seconds. No paths, queries, token, IP address, merchant ID, cookies or raw headers in diagnostic logs.
- Preserve the original transparent user agent. No proxy rotation, browser impersonation, fallback after 429, background polling, dependencies, paid services, or database changes.
- 41 local unit/regression tests pass (previous 32 + 9). PR #35 CI #91 passed all 41 under Node 22, Prisma, fresh-process save persistence and shop isolation, typecheck, lint, and full build: https://github.com/petercwato-lang/Shopify-Price-Finder/actions/runs/49718176621. Merged code at f1615cf05f9edba83e6b833017e03bad0e7d0432. One embedded check against a permitted product still required. This reduces repeat load; it cannot guarantee a retailer will accept automated requests or resolve the unexplained laptop-specific 429.
- Next HP session: stop the current dev process, pull the tested patch, start npm run dev:local, and test only one permitted product link after any retailer cooldown. If limited, inspect the PowerShell [price-check] diagnostic, do not attempt to bypass the restriction, and use manual entry.

## 16 Dec embedded 429 trace after PR #35
- Peter performed a single Wato’s product check after pulling/restarting. The PowerShell diagnostic reported actual upstream HTTP 429, host watosoutdoorsupplies.com, Retry-After present and 60 effective seconds, at 15:36 AEDT. The endpoint category was clipped in the photographed console, so the exact endpoint cannot be established from the photo; no further requests to identify it. Authentication and save/restart tests passed; the actual laptop cause of storefront throttling remains uncertain.
- Shopify Sidekick confirms the appropriate separation: the installed store catalogue already uses authorized Admin GraphQL (`app/catalogue.server.js`); no change needed. External prices require permitted public access or separately authorized Storefront API / feed. Do not use the development store's token against Wato’s or another merchant; no secret values in chat, repo or logs. Tokenless Storefront GraphQL is documented for supported product queries, but permission and throttling still apply; do not automatically fall back to another API after a blocked request. Future optional source connector should be explicitly opted in, read-only, currency/variant-aware, and separately tested. A separate controlled fixture can prove the embedded request/quote path without contacting a rate-limited retailer.
- No live store changes or further retailer requests. Manual entry is not evidence of a successful automatic check.

## Dev-store acceptance checklist
1. Pull current main and run npm test and npm run build. Start npm run dev (stop previous dev processes first).
2. Confirm existing test product prices load. The dashboard shows product variant if applicable and shop currency.
3. Use a known public HTTPS link to an individual, equivalent product (not a collection) in the test store currency. Paste the link. Click Check competitor price. Verify price, product title, variant, stock and currency against the retailer itself. Click Use this price (verify unknown currency first); check dollar/percentage difference.
4. Try a second link with no supported price, a different currency, and a private/non-HTTPS URL. No quote should be applied automatically.
5. Check Previous/Next on a catalogue with more than 50 products. Manual search only filters the loaded page; changing pages discards unsaved inputs.
6. Save a manual comparison, refresh, stop/restart the development server, and confirm the same comparison remains. Test per-shop isolation before release.
7. Where a retailer limits automated checks, wait for its indicated cooldown; use manual entry or another permitted, equivalent product instead. Do not repeatedly retry a blocked retailer.

## Before paid launch
- Verify repaired save request authentication, per-shop isolation and persistence across restart.
- Implement variant-specific and multiple competitors with a migration and tests; no existing comparisons should be lost.
- Add full-catalogue search, automatic product matches, monitoring and price/stock change history and alerts.
- Confirm permissions, per-shop usage quotas/rate limits, abuse protections, network egress allow policy and privacy/deletion webhooks; security review before exposing arbitrary-URL checks to public merchants.
- Test a range of real Australian competitors (respect retailer terms and crawler limits). Script-only or bot-blocked websites fall back to manual pricing; HTTPS and public IPv4 support only; unknown currencies require merchant verification; no conversion or repricing. Price check uses public structured data, not a guarantee of displayed/cart price.
- Choose production hosting and durable storage after measuring load; SQLite dev database is not a production multi-instance storage strategy. Keep OPF separate.
- Build subscription/billing, privacy policy, listing, review and release. Do not publish or bill yet.

## Ownership
Larry: GitHub integration, review, app/test fixes. Frank: independent extraction and matching research. Peter: product priorities, development-store acceptance and launch approval.
Source proposal: Frank, Competitor price extractor proposal for Larry.zip (7 December 2026). Reworked transport, parser, tests and UI integration; do not merge the raw proposal.
