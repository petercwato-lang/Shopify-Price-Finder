/* eslint react/prop-types: off -- This JavaScript dashboard uses internal loader data and row props. */
import { Link, useLoaderData, useLocation, useNavigation } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import { useEffect, useId, useState } from "react";

import db from "../db.server";
import { authenticate } from "../shopify.server";
import { loadCataloguePage } from "../catalogue.server";
import { publicAuthorisedSources } from "../authorised-storefront.server";

export async function loader({ request }) {
  const { admin, session } = await authenticate.admin(request);
  const catalogue = await loadCataloguePage({ admin, db, shop: session.shop, url: request.url });
  return { ...catalogue, authorisedSources: publicAuthorisedSources(session.shop) };
}

function formatMoney(value, currency) {
  const number = Number(value);
  if (value === null || !Number.isFinite(number)) return "Unavailable";

  return new Intl.NumberFormat("en-AU", {
    style: "currency",
    currency,
  }).format(number);
}

function retryHint(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return "";
  if (seconds < 60) return " Wait at least " + Math.ceil(seconds) + " seconds.";
  if (seconds < 3600) return " Wait at least " + Math.ceil(seconds / 60) + " minute(s).";
  if (seconds < 86400) return " Wait at least " + Math.ceil(seconds / 3600) + " hour(s).";
  return " Wait at least " + Math.ceil(seconds / 86400) + " day(s).";
}

function ProductRow({ product, savedComparison, currency, hidden, onSaved, authorisedSources }) {
  const shopify = useAppBridge();
  const id = useId();
  const [checking, setChecking] = useState(false);
  const [quote, setQuote] = useState(null);
  const [checkError, setCheckError] = useState("");
  const [confirmedCurrency, setConfirmedCurrency] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [saveResult, setSaveResult] = useState(null);
  const [competitorPrice, setCompetitorPrice] = useState(
    savedComparison?.competitorPrice ?? "",
  );
  const [competitorUrl, setCompetitorUrl] = useState(
    savedComparison?.competitorUrl ?? "",
  );

  useEffect(() => {
    setCompetitorPrice(savedComparison?.competitorPrice ?? "");
    setCompetitorUrl(savedComparison?.competitorUrl ?? "");
  }, [savedComparison?.competitorPrice, savedComparison?.competitorUrl]);

  async function saveComparison(event) {
    event.preventDefault();
    if (isSaving || checking) return;
    const body = new FormData(event.currentTarget);
    setIsSaving(true);
    setSaveResult(null);
    try {
      const token = await shopify.idToken();
      const response = await fetch("/app/save-comparison", {
        method: "POST",
        headers: { Authorization: "Bearer " + token },
        body,
        redirect: "error",
        signal: AbortSignal.timeout(15000),
      });
      const data = await response.json();
      if (response.ok && data.success && data.comparison) {
        setCompetitorPrice(data.comparison.competitorPrice);
        setCompetitorUrl(data.comparison.competitorUrl);
        setSaveResult(data);
        onSaved(product.id, data.comparison);
      } else {
        setSaveResult({ success: false, error: data.error || "Could not save. Refresh the app and try again." });
      }
    } catch {
      setSaveResult({ success: false, error: "Could not confirm the save. Refresh to check the saved comparison, then try again if needed." });
    } finally {
      setIsSaving(false);
    }
  }

  async function checkPrice() {
    if (checking || isSaving) return;
    setChecking(true);
    setQuote(null);
    setCheckError("");
    setConfirmedCurrency(false);
    try {
      const token = await shopify.idToken();
      const response = await fetch("/app/fetch-competitor-price", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
        body: JSON.stringify({ url: competitorUrl }),
        signal: AbortSignal.timeout(15000),
        redirect: "error",
      });
      const data = await response.json().catch(() => null);
      if (!response.ok || !data?.success || !data.result) {
        const message = data?.error || (response.status === 429
          ? "Price check temporarily limited. Wait before trying again, or enter the verified price manually."
          : "Price check failed. Enter the price manually.");
        setCheckError(message + retryHint(data?.retryAfterSeconds));
      } else {
        setQuote(data.result);
      }
    } catch {
      setCheckError("Could not check the price. Refresh the app or enter it manually.");
    } finally {
      setChecking(false);
    }
  }

  function useQuote() {
    if (!quote || (quote.currency && quote.currency !== currency) ||
        (!quote.currency && !confirmedCurrency)) return;
    setCompetitorPrice(String(quote.price));
    setCompetitorUrl(quote.url);
    setQuote(null);
    setConfirmedCurrency(false);
  }

  const competitorNumber = Number(competitorPrice);
  const hasCompetitorPrice =
    String(competitorPrice).trim() !== "" && Number.isFinite(competitorNumber) && competitorNumber >= 0 && product.price !== null;
  const difference = hasCompetitorPrice
    ? Math.round((product.price - competitorNumber) * 1e6) / 1e6
    : null;

  const percentage = difference !== null && competitorNumber > 0 ? (difference / competitorNumber) * 100 : null;
  const saved = saveResult?.success === true &&
    Number(competitorPrice) === Number(saveResult?.comparison?.competitorPrice) &&
    competitorUrl === saveResult?.comparison?.competitorUrl;
  const error = saveResult?.success === false ? saveResult.error : null;
  const hasSavedComparison = Boolean(savedComparison || saveResult?.success);
  let link = null;
  try {
    const url = new URL(competitorUrl.includes("://") ? competitorUrl : "https://" + competitorUrl);
    if (["https:", "http:"].includes(url.protocol) && url.hostname.includes(".") && !url.username && !url.password) link = url.href;
  } catch { /* Keep invalid links inactive. */ }

  const approvedSource = link && authorisedSources?.find(source => source.hosts.includes(new URL(link).hostname.toLowerCase().replace(/\.$/, "").replace(/^www\./, "")));
  return (
    <tr hidden={hidden}>
      <td style={styles.cell}>
        <strong>{product.title}</strong>
        {product.variantTitle && product.variantTitle !== "Default Title" && <div style={styles.hint}>First variant: {product.variantTitle}</div>}
      </td>

      <td style={styles.cell}>{formatMoney(product.price, currency)}</td>

      <td style={styles.cell}>
        <form onSubmit={saveComparison}>
          <input type="hidden" name="productId" value={product.id} />
          <input type="hidden" name="productTitle" value={product.title} />
          <input type="hidden" name="shopifyPrice" value={product.price} />

          <div style={styles.fieldGroup}>
            <label style={styles.label} htmlFor={id + "-price"}>Competitor price ({currency})</label>
            <input
              type="number"
              id={id + "-price"}
              name="competitorPrice"
              min="0"
              step={10 ** -new Intl.NumberFormat("en-AU", { style: "currency", currency }).resolvedOptions().maximumFractionDigits}
              placeholder="0.00"
              value={competitorPrice}
              onChange={(event) => setCompetitorPrice(event.target.value)}
              style={styles.priceInput}
              disabled={isSaving}
              required
            />
          </div>

          <div style={styles.fieldGroup}>
            <label style={styles.label} htmlFor={id + "-url"}>Competitor URL</label>
            <input
              type="text"
              inputMode="url"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck="false"
              id={id + "-url"}
              name="competitorUrl"
              placeholder="competitor.com/product"
              value={competitorUrl}
              onChange={(event) => {
                setCompetitorUrl(event.target.value);
                setQuote(null);
                setCheckError("");
                setConfirmedCurrency(false);
              }}
              disabled={checking || isSaving}
              style={styles.urlInput}
            />
            <div style={styles.hint}>
              Paste the direct link to the same individual product and variant, not a collection. Verify the currency matches {currency}.
            </div>
          </div>

          <div style={{ marginBottom: 12 }}>
            <button type="button" style={styles.checkButton} onClick={checkPrice}
              disabled={checking || isSaving || !competitorUrl.trim()}>
              {checking ? "Checking price…" : approvedSource ? "Check authorised price" : "Check competitor price"}
            </button>
            {approvedSource && <div style={styles.hint}>Authorised Shopify Storefront API · {approvedSource.country} · {approvedSource.currency}</div>}
            {checkError && <div role="status" style={styles.rowError}>{checkError}</div>}
            {quote && (
              <div style={styles.quote} role="status">
                <strong>{quote.currency ? formatMoney(quote.price, quote.currency) : String(quote.price) + " (currency unknown)"}</strong>
                <div>{quote.title || "Product price"}{quote.variantTitle && quote.variantTitle !== "Default Title" ? " · " + quote.variantTitle : ""} · {quote.source}</div>
                <div>{quote.cached ? "Cached price (not a new check)" : "Retrieved price"} · Checked {new Date(quote.fetchedAt).toLocaleString("en-AU")}</div>
                <div>Stock: {quote.availability.replaceAll("_", " ")}</div>
                {quote.compareAtPrice !== null && <div>Regular price: {quote.currency ? formatMoney(quote.compareAtPrice, quote.currency) : quote.compareAtPrice}</div>}
                <div>Check the exact product, variant, stock and currency before using this price.</div>
                {quote.currency && quote.currency !== currency && <div style={styles.rowError}>Different currency — enter a verified {currency} price manually.</div>}
                {!quote.currency && (
                  <label style={{ display: "block", marginTop: 8 }}>
                    <input type="checkbox" checked={confirmedCurrency} onChange={(event) => setConfirmedCurrency(event.target.checked)} />
                    {" "}I verified this price is in {currency}
                  </label>
                )}
                <button type="button" style={styles.checkButton} onClick={useQuote}
                  disabled={isSaving || Boolean(quote.currency && quote.currency !== currency) || (!quote.currency && !confirmedCurrency)}>
                  Use this price
                </button>
              </div>
            )}
          </div>
          <button
            type="submit"
            style={{
              ...styles.saveButton,
              ...(isSaving ? styles.disabledButton : {}),
            }}
            disabled={isSaving || checking || product.price === null}
          >
            {isSaving
              ? "Saving..."
              : hasSavedComparison
                ? "Update comparison"
                : "Save comparison"}
          </button>

          {saved && <div style={styles.savedMessage}>✓ Comparison saved</div>}
          {error && <div style={styles.rowError}>{error}</div>}
          {savedComparison?.updatedAt && !saved && (
            <div style={styles.lastSaved}>Saved comparison</div>
          )}
        </form>
      </td>

      <td style={styles.cell}>
        {difference === null ? (
          <span style={styles.muted}>{product.price === null ? "Shopify price unavailable" : "Enter competitor price"}</span>
        ) : difference > 0 ? (
          <div style={styles.dearer}>
            +{formatMoney(difference, currency)}
            <div style={styles.smallText}>Your Shopify price is dearer{percentage !== null ? ` (${percentage.toFixed(1)}%)` : ""}</div>
          </div>
        ) : difference < 0 ? (
          <div style={styles.cheaper}>
            {formatMoney(difference, currency)}
            <div style={styles.smallText}>Your Shopify price is cheaper{percentage !== null ? ` (${Math.abs(percentage).toFixed(1)}%)` : ""}</div>
          </div>
        ) : (
          <div style={styles.same}>
            {formatMoney(0, currency)}
            <div style={styles.smallText}>Same price</div>
          </div>
        )}
      </td>

      <td style={styles.cell}>
        {competitorUrl.trim() && link ? (
          <a
            href={link}
            target="_blank"
            rel="noreferrer"
            style={styles.link}
          >
            Open competitor
          </a>
        ) : (
          <span style={styles.muted}>{competitorUrl.trim() ? "Invalid link" : "No competitor link"}</span>
        )}
      </td>
    </tr>
  );
}

export default function Index() {
  const { products, comparisons, currency, pageInfo, authorisedSources } = useLoaderData();
  const location = useLocation();
  const navigation = useNavigation();
  function cataloguePage(direction, cursor) {
    const params = new URLSearchParams(location.search);
    params.delete("after");
    params.delete("before");
    params.delete("id_token");
    params.set(direction, cursor);
    return location.pathname + "?" + params.toString();
  }
  const [justSaved, setJustSaved] = useState({});
  const savedCount = products.filter((product) => comparisons?.[product.id] || justSaved[product.id]).length;
  function recordSave(productId, comparison) {
    setJustSaved((previous) => ({ ...previous, [productId]: comparison }));
  }
  const [search, setSearch] = useState("");
  const visibleProducts = products.filter((product) => product.title.toLowerCase().includes(search.trim().toLowerCase()));

  return (
    <div style={styles.page}>
      <div style={styles.header}>
        <h1 style={styles.title}>Shopify Price Finder</h1>
        <p style={styles.subtitle}>
          Compare Shopify prices with public competitor prices. Check and review a quote before using it.
        </p>
        <div style={styles.summary}>
          {products.length} products on this page · {savedCount} saved comparisons on this page · {currency}
        </div>
      </div>

      <div style={styles.card}>
        <div style={{ padding: "16px" }}>
          <label style={styles.label} htmlFor="product-search">Search loaded products</label>
          <input id="product-search" type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search by product name" style={styles.urlInput} />
          <span style={{ marginLeft: "12px" }}>{visibleProducts.length} of {products.length} shown</span>
          <p style={styles.hint}>Search filters this page. Use Previous / Next to browse the catalogue in batches of 50. Unsaved entries are lost when changing pages.</p>
          <div style={{ display: "flex", gap: 14, alignItems: "center" }}>
            {pageInfo?.hasPreviousPage && pageInfo.startCursor && <Link to={cataloguePage("before", pageInfo.startCursor)} style={styles.link}>Previous 50</Link>}
            {pageInfo?.hasNextPage && pageInfo.endCursor && <Link to={cataloguePage("after", pageInfo.endCursor)} style={styles.link}>Next 50</Link>}
            {navigation.state !== "idle" && <span role="status">Loading…</span>}
          </div>
          <p style={{ color: "#6d7175", fontSize: 13 }}>Development preview: price checks never save comparisons or change Shopify prices. Retailer limits are respected; manual entry is always available.</p>
        </div>
        {products.length > 0 && visibleProducts.length === 0 && <div style={styles.empty}>No matching products on this page.</div>}
        {products.length === 0 ? (
          <div style={styles.empty}>No Shopify products found.</div>
        ) : (
          <div style={styles.tableWrapper}>
            <table style={styles.table}>
              <thead>
                <tr>
                  <th style={styles.heading}>Product</th>
                  <th style={styles.heading}>Shopify Price</th>
                  <th style={styles.heading}>Competitor</th>
                  <th style={styles.heading}>Price Difference</th>
                  <th style={styles.heading}>Competitor Link</th>
                </tr>
              </thead>
              <tbody>
                {products.map((product) => (
                  <ProductRow
                    key={product.id}
                    product={product}
                    currency={currency}
                    authorisedSources={authorisedSources}
                    hidden={!visibleProducts.includes(product)}
                    savedComparison={justSaved[product.id] || comparisons?.[product.id] || null}
                    onSaved={recordSave}
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

const styles = {
  page: {
    minHeight: "100vh",
    padding: "32px",
    background: "#f4f6f8",
    fontFamily:
      '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif',
  },
  header: { maxWidth: "1400px", margin: "0 auto 24px auto" },
  title: { margin: 0, fontSize: "32px", fontWeight: 700, color: "#202223" },
  subtitle: { margin: "8px 0 0", fontSize: "16px", color: "#6d7175" },
  summary: { marginTop: "12px", fontSize: "14px", fontWeight: 600, color: "#4a4a4a" },
  card: {
    maxWidth: "1400px",
    margin: "0 auto",
    background: "#ffffff",
    borderRadius: "12px",
    overflow: "hidden",
    boxShadow: "0 1px 5px rgba(0, 0, 0, 0.12)",
  },
  tableWrapper: { overflowX: "auto" },
  table: { width: "100%", borderCollapse: "collapse" },
  heading: {
    padding: "16px",
    textAlign: "left",
    background: "#f7f7f7",
    borderBottom: "1px solid #ddd",
    fontSize: "14px",
    color: "#303030",
  },
  cell: {
    padding: "16px",
    verticalAlign: "top",
    borderBottom: "1px solid #e5e5e5",
    color: "#303030",
  },
  fieldGroup: { marginBottom: "10px" },
  label: {
    display: "block",
    marginBottom: "4px",
    fontSize: "12px",
    fontWeight: 600,
    color: "#616161",
  },
  priceInput: {
    width: "140px",
    padding: "10px",
    border: "1px solid #c9cccf",
    borderRadius: "6px",
    fontSize: "14px",
  },
  urlInput: {
    width: "280px",
    maxWidth: "100%",
    padding: "10px",
    border: "1px solid #c9cccf",
    borderRadius: "6px",
    fontSize: "14px",
    boxSizing: "border-box",
  },
  hint: {
    marginTop: "4px",
    maxWidth: "280px",
    color: "#6d7175",
    fontSize: "11px",
    lineHeight: 1.35,
  },
  saveButton: {
    marginTop: "2px",
    padding: "10px 20px",
    border: "none",
    borderRadius: "6px",
    background: "#008060",
    color: "#ffffff",
    fontWeight: 600,
    cursor: "pointer",
  },
  disabledButton: { opacity: 0.6, cursor: "wait" },
  checkButton: { padding: "9px 14px", marginTop: 6, background: "#fff", border: "1px solid #a6b4b0", borderRadius: 6, color: "#155c4b", fontWeight: 600, cursor: "pointer" },
  quote: { marginTop: 8, padding: 10, border: "1px solid #d3e0dc", borderRadius: 6, background: "#f1f8f5", fontSize: 13, maxWidth: 280, lineHeight: 1.5 },
  savedMessage: {
    marginTop: "8px",
    color: "#008060",
    fontSize: "13px",
    fontWeight: 600,
  },
  lastSaved: { marginTop: "8px", color: "#6d7175", fontSize: "12px" },
  rowError: {
    marginTop: "8px",
    maxWidth: "280px",
    color: "#b42318",
    fontSize: "12px",
    fontWeight: 600,
  },
  cheaper: { color: "#008060", fontWeight: 700 },
  dearer: { color: "#d72c0d", fontWeight: 700 },
  same: { color: "#5c5f62", fontWeight: 700 },
  smallText: { marginTop: "4px", fontSize: "12px", fontWeight: 400 },
  muted: { color: "#8c9196" },
  link: { color: "#2c6ecb", fontWeight: 600, textDecoration: "none" },
  empty: { padding: "40px", textAlign: "center", color: "#6d7175" },
};
