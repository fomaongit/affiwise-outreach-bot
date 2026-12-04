import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api.js';
import Skeleton from '../components/Skeleton.jsx';
import SlideTabs from '../components/SlideTabs.jsx';
import CountryCombobox from '../components/CountryCombobox.jsx';
import { countryName, countryFlag } from '../utils/countries.js';

const money = (value) => `$${Number(value || 0).toFixed(2)}`;

const PROVIDER_MODE = [
  { key: 'auto', label: 'Auto (best)' },
  { key: 'manual', label: 'Manual' },
];

const PROVIDER_BOT_LINKS = {
  maxtg: 'https://t.me/@MOO1OBOT',
  elitetg: 'https://t.me/@ELITE_TG1BOT',
};

function useDebounced(value, delay = 400) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}

export default function PurchasePage() {
  const [stocks, setStocks] = useState(null);
  const [providers, setProviders] = useState([]);
  const [metaLoading, setMetaLoading] = useState(true);
  const [metaLoaded, setMetaLoaded] = useState(false);
  const [items, setItems] = useState([{ country: '', quantity: 10 }]);
  const [autoProvider, setAutoProvider] = useState(true);
  const [forcedProvider, setForcedProvider] = useState('maxtg');
  const [quote, setQuote] = useState(null);
  const [quoteKey, setQuoteKey] = useState(null);
  const [quoteLoading, setQuoteLoading] = useState(false);
  const [quoteError, setQuoteError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [order, setOrder] = useState(null);
  const [runtime, setRuntime] = useState(null);
  const [proxySummary, setProxySummary] = useState(null);
  const [proxySummaryLoading, setProxySummaryLoading] = useState(false);
  const [proxySummaryOrderId, setProxySummaryOrderId] = useState(null);
  const [busy, setBusy] = useState(false);
  const pollRef = useRef(null);
  const dismissedShortfallRef = useRef(null);

  // Stable signature of the current shortfall set so we don't re-show a
  // notice the user explicitly dismissed (until the shortfall actually changes).
  const shortfallSignature = (shortfalls) =>
    (shortfalls || [])
      .map((s) => `${s.country}:${s.missing}`)
      .sort()
      .join('|');

  const debouncedItems = useDebounced(items, 300);
  const mode = useMemo(() => ({ autoProvider, forcedProvider }), [autoProvider, forcedProvider]);
  const currentQuoteItems = useMemo(
    () => items.filter((row) => row.country && Number(row.quantity) > 0),
    [items],
  );
  const debouncedQuoteItems = useMemo(
    () => debouncedItems.filter((row) => row.country && Number(row.quantity) > 0),
    [debouncedItems],
  );
  const currentQuoteKey = JSON.stringify({ items: currentQuoteItems, ...mode });
  const debouncedQuoteKey = JSON.stringify({ items: debouncedQuoteItems, ...mode });
  const quotePending = currentQuoteItems.length > 0
    && (quoteLoading || currentQuoteKey !== debouncedQuoteKey || quoteKey !== currentQuoteKey);
  const displayQuote = quoteKey === currentQuoteKey ? quote : null;
  const terminalOrder = order && ['completed', 'partial', 'failed', 'cancelled'].includes(order.status);

  // Total is derived from the row quantities so it always stays in sync —
  // editing a row updates the total, and editing the total redistributes the rows.
  const total = useMemo(
    () => items.reduce((sum, row) => sum + (Number(row.quantity) || 0), 0),
    [items],
  );

  const countryOptions = useMemo(() => {
    if (!stocks) return [];
    const map = new Map();
    for (const providerId of Object.keys(stocks)) {
      for (const entry of stocks[providerId]?.entries || []) {
        const current = map.get(entry.countryCode) || { code: entry.countryCode, available: 0, price: entry.price };
        current.available += entry.available;
        if (!current.price) current.price = entry.price;
        map.set(entry.countryCode, current);
      }
    }
    return [...map.values()].sort((a, b) => b.available - a.available);
  }, [stocks]);

  async function loadMeta() {
    setMetaLoading(true);
    try {
      const [providerData, stockData] = await Promise.all([api.get('/providers'), api.get('/stock')]);
      setProviders(providerData.providers || []);
      setStocks(stockData.stocks || null);
      setMetaLoaded(true);
    } catch (error) {
      setQuoteError(error.message);
    } finally {
      setMetaLoading(false);
    }
  }

  useEffect(() => {
    loadMeta();
  }, []);

  useEffect(() => {
    const clean = debouncedItems.filter((row) => row.country && Number(row.quantity) > 0);
    if (!clean.length) {
      setQuote(null);
      setQuoteKey(null);
      setQuoteLoading(false);
      return;
    }
    const requestQuoteKey = JSON.stringify({ items: clean, ...mode });
    let cancelled = false;
    setQuoteLoading(true);
    setQuoteError(null);
    api
      .post('/quote', { items: clean, autoProvider: mode.autoProvider, forcedProvider: mode.forcedProvider })
      .then((data) => {
        if (cancelled) return;
        setQuote(data);
        setQuoteKey(requestQuoteKey);
        if (data.shortfalls?.length) {
          const sig = shortfallSignature(data.shortfalls);
          if (dismissedShortfallRef.current !== sig) {
            setNotice({ kind: 'stock', shortfalls: data.shortfalls });
          }
        }
      })
      .catch((error) => {
        if (!cancelled) setQuoteError(error.message);
      })
      .finally(() => {
        if (!cancelled) setQuoteLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [debouncedItems, mode]);

  useEffect(() => {
    if (!order?._id) return undefined;
    const active = ['quoted', 'awaiting_funds', 'running'].includes(order.status);
    if (!active) return undefined;
    pollRef.current = setInterval(async () => {
      try {
        const data = await api.get(`/orders/${order._id}`);
        setOrder(data.order);
        setRuntime(data.runtime);
      } catch {
        /* ignore transient polling errors */
      }
    }, 2500);
    return () => clearInterval(pollRef.current);
  }, [order?._id, order?.status]);

  // When an order finishes, refresh the proxy pool to surface any shortage.
  useEffect(() => {
    if (!order) return;
    if (!terminalOrder) return;
    let cancelled = false;
    setProxySummaryLoading(true);
    api.get('/proxies')
      .then((data) => {
        if (!cancelled) {
          setProxySummary(data);
          setProxySummaryOrderId(order._id);
        }
      })
      .catch(() => {})
      .finally(() => { if (!cancelled) setProxySummaryLoading(false); });
    return () => { cancelled = true; };
  }, [order?.status, order?._id]);

  function updateItem(index, patch) {
    setQuoteLoading(true);
    setItems((prev) => prev.map((row, idx) => (idx === index ? { ...row, ...patch } : row)));
  }

  function changeTotal(next) {
    setQuoteLoading(true);
    const value = Math.max(1, Number(next) || 1);
    setItems((prev) => {
      if (prev.length <= 1) return prev.length ? [{ ...prev[0], quantity: value }] : prev;
      const sum = prev.reduce((acc, row) => acc + (Number(row.quantity) || 0), 0) || 1;
      let allocated = 0;
      return prev.map((row, idx) => {
        if (idx === prev.length - 1) return { ...row, quantity: Math.max(1, value - allocated) };
        const qty = Math.max(1, Math.round(((Number(row.quantity) || 0) / sum) * value));
        allocated += qty;
        return { ...row, quantity: qty };
      });
    });
  }

  function addRow() {
    setItems((prev) => [...prev, { country: '', quantity: 1 }]);
  }

  function removeRow(index) {
    setQuoteLoading(true);
    setItems((prev) => prev.filter((_, idx) => idx !== index));
  }

  function applySuggestion(index, code) {
    updateItem(index, { country: code });
    setNotice(null);
  }

  async function startPurchase() {
    setBusy(true);
    setNotice(null);
    try {
      const clean = items.filter((row) => row.country && Number(row.quantity) > 0);
      const data = await api.post('/orders', { items: clean, autoProvider, forcedProvider });
      setOrder(data.order);
      setRuntime(null);
    } catch (error) {
      if (error.status === 409 && error.data?.quote) {
        setQuote(error.data.quote);
          setQuoteKey(currentQuoteKey);
        if (error.data.quote.requiresFunding?.length) setNotice({ kind: 'funds', quote: error.data.quote });
        else if (error.data.quote.shortfalls?.length) {
          const sig = shortfallSignature(error.data.quote.shortfalls);
          if (dismissedShortfallRef.current !== sig) {
            setNotice({ kind: 'stock', shortfalls: error.data.quote.shortfalls });
          }
        }
        else setQuoteError(error.message);
      } else {
        setQuoteError(error.message);
      }
    } finally {
      setBusy(false);
    }
  }

  async function cancelOrder() {
    if (!order?._id) return;
    try {
      const data = await api.post(`/orders/${order._id}/cancel`, {});
      setOrder(data.order);
    } catch (error) {
      setQuoteError(error.message);
    }
  }

  const funded = displayQuote?.requiresFunding || [];
  const canProceed = displayQuote?.canProceed && funded.length === 0;

  return (
    <div className="page">
      {terminalOrder && (proxySummaryLoading || proxySummaryOrderId !== order._id) && (
        <div className="alert warn"><Skeleton width="65%" height={14} /></div>
      )}
      {proxySummaryOrderId === order?._id && proxySummary && proxySummary.unboundAccounts > 0 && (
        <div className="alert warn">
          <strong>{proxySummary.unboundAccounts} account(s) have no proxy.</strong>{' '}
          They will <strong>not</strong> send outreach until you buy{' '}
          <strong>{proxySummary.proxiesNeeded}</strong> more prox{proxySummary.proxiesNeeded === 1 ? 'y' : 'ies'}
          (1 proxy per {proxySummary.accountsPerProxy} accounts).
          <br />
          Go to the <strong>Proxies</strong> tab to add them before using these accounts.
        </div>
      )}

      <section className="card">
        <h2>Purchase accounts</h2>
        <div className="row">
          <label className="field">
            <span>Total quantity</span>
            <input
              type="number"
              min="1"
              value={total}
              onChange={(event) => changeTotal(event.target.value)}
            />
          </label>
          <label className="field">
            <span>Provider mode</span>
            <SlideTabs
              className="segmented"
              itemClassName="seg"
              indicatorClassName="slide-indicator"
              items={PROVIDER_MODE}
              value={autoProvider ? 'auto' : 'manual'}
                onChange={(key) => {
                  setQuoteLoading(true);
                  setAutoProvider(key === 'auto');
                }}
            />
          </label>
          {!autoProvider && (metaLoading || !metaLoaded ? (
            <label className="field">
              <span>Preferred provider</span>
              <Skeleton width={180} height={42} style={{ borderRadius: 10 }} />
            </label>
          ) : (
            <label className="field">
              <span>Preferred provider</span>
              <select value={forcedProvider} onChange={(event) => {
                setQuoteLoading(true);
                setForcedProvider(event.target.value);
              }}>
                {providers.map((provider) => (
                  <option key={provider.provider} value={provider.provider} disabled={!provider.keySet}>
                    {provider.label}{provider.keySet ? '' : ' (no key)'}
                  </option>
                ))}
              </select>
            </label>
          ))}
        </div>

        <div className="rows">
          {items.map((row, index) => {
            const countryPrice = countryOptions.find((o) => o.code === row.country)?.price;
            return (
            <div className="row" key={index}>
              <label className="field grow">
                <span className="field-label">
                  Country
                  {metaLoading || !metaLoaded
                    ? <Skeleton className="country-price-tag" width={92} height={14} />
                    : countryPrice ? <span className="country-price-tag">{money(countryPrice)} / account</span> : null}
                </span>
                {metaLoading || !metaLoaded
                  ? <Skeleton width="100%" height={42} style={{ borderRadius: 10 }} />
                  : <CountryCombobox
                      value={row.country}
                      options={countryOptions}
                      onChange={(code) => updateItem(index, { country: code })}
                    />}
              </label>
              <label className="field">
                <span>Quantity</span>
                <input
                  type="number"
                  min="1"
                  value={row.quantity}
                  onChange={(event) => updateItem(index, { quantity: Math.max(1, Number(event.target.value) || 1) })}
                />
              </label>
              <button className="ghost" onClick={() => removeRow(index)} disabled={items.length === 1}>Remove</button>
            </div>
            );
          })}
          <button className="ghost" onClick={addRow}>+ Add country</button>
        </div>
      </section>

      {quoteError && <div className="alert error">{quoteError}</div>}

      {(quotePending || displayQuote?.ok) && (
        <section className="card">
          <h2>Live cost</h2>
          <div className="provider-grid">
            {quotePending ? (
              <>
                <div className="skeleton-card">
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                    <div className="skeleton-line medium" />
                    <div className="skeleton-line" style={{ width: 80 }} />
                  </div>
                  <div className="skeleton skeleton-cost" />
                  <div className="skeleton-line short" />
                </div>
                <div className="skeleton-card">
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                    <div className="skeleton-line medium" />
                    <div className="skeleton-line" style={{ width: 80 }} />
                  </div>
                  <div className="skeleton skeleton-cost" />
                  <div className="skeleton-line short" />
                </div>
              </>
            ) : autoProvider ? (
              // Auto mode: show the cheapest (primary) provider as the main card,
              // and any fill-up provider as a secondary "top-up" card.
              (() => {
                const used = (displayQuote.providers || []).filter((p) => p.cost > 0);
                const primary = used.find((p) => p.primaryCost > 0) || used[0];
                const fillups = used.filter((p) => p !== primary && p.fillupCost > 0);
                return (
                  <>
                    {primary && (
                      <div key={primary.provider} className={`provider-card used ${!primary.sufficient ? 'insufficient' : ''}`}>
                        <div className="provider-head">
                          <strong>{primary.label}</strong>
                          {primary.keySet ? (
                            <div className={`balance-block ${primary.balanceOk ? 'ok' : 'warn'}`}>
                              <span className="balance-label">API balance</span>
                              <span className="balance-amount">
                                {primary.balanceOk ? money(primary.balance) : 'unavailable'}
                              </span>
                            </div>
                          ) : (
                            <span className="badge muted">no key</span>
                          )}
                        </div>
                        <div className="provider-cost">{money(primary.cost)}</div>
                        <div className="provider-meta">{primary.quantity} accounts</div>
                      </div>
                    )}
                    {fillups.map((p) => (
                      <div key={p.provider} className={`provider-card fillup ${!p.sufficient ? 'insufficient' : ''}`}>
                        <div className="provider-head">
                          <strong>{p.label}</strong>
                          {p.keySet ? (
                            <div className={`balance-block ${p.balanceOk ? 'ok' : 'warn'}`}>
                              <span className="balance-label">API balance</span>
                              <span className="balance-amount">
                                {p.balanceOk ? money(p.balance) : 'unavailable'}
                              </span>
                            </div>
                          ) : (
                            <span className="badge muted">no key</span>
                          )}
                        </div>
                        <div className="provider-cost">{money(p.cost)}</div>
                        <div className="provider-meta">{p.quantity} accounts (top-up)</div>
                      </div>
                    ))}
                  </>
                );
              })()
            ) : (
              // Manual mode: show the selected provider's card.
              (displayQuote.providers || []).filter((p) => p.cost > 0).map((provider) => (
                <div key={provider.provider} className={`provider-card used ${!provider.sufficient ? 'insufficient' : ''}`}>
                  <div className="provider-head">
                    <strong>{provider.label}</strong>
                    {provider.keySet ? (
                      <div className={`balance-block ${provider.balanceOk ? 'ok' : 'warn'}`}>
                        <span className="balance-label">API balance</span>
                        <span className="balance-amount">
                          {provider.balanceOk ? money(provider.balance) : 'unavailable'}
                        </span>
                      </div>
                    ) : (
                      <span className="badge muted">no key</span>
                    )}
                  </div>
                  <div className="provider-cost">{money(provider.cost)}</div>
                  <div className="provider-meta">{provider.quantity} accounts</div>
                </div>
              ))
            )}
          </div>
          {displayQuote?.ok && (
            <>
              <div className="total-line">
                <span>Total</span>
                <strong>{money(displayQuote.totalCost)}</strong>
              </div>

              {funded.map((funding, index) => {
                const botLink = PROVIDER_BOT_LINKS[funding.provider];
                return (
                  <div key={index} className="alert error">
                    <div>
                      Insufficient balance, you need{' '}
                      <strong>{money(funding.amount)}</strong> more to complete this purchase.
                    </div>
                    {botLink && (
                      <div style={{ marginTop: 6 }}>
                        Open this bot ({' '}
                        <a href={botLink} target="_blank" rel="noopener noreferrer">{botLink.replace('https://', '')}</a>
                        {' '}) to topup your account balance and try again.
                      </div>
                    )}
                  </div>
                );
              })}

              {(displayQuote.warnings || [])
                .filter((w) => w.code !== 'insufficient_stock' && w.code !== 'insufficient_funds' && w.code !== 'borrowed_quota_funding')
                .map((warning, index) => (
                  <div key={index} className={`alert ${warning.level === 'error' ? 'error' : warning.level === 'warn' ? 'warn' : 'info'}`}>
                    {warning.message}
                  </div>
                ))}

              <div className="actions">
                <button className="primary" disabled={!canProceed || busy} onClick={startPurchase}>
                  {busy ? 'Starting...' : `Buy ${displayQuote.fulfilledQuantity} accounts for ${money(displayQuote.totalCost)}`}
                </button>
              </div>
            </>
          )}
        </section>
      )}

      {order && (
        <section className="card">
          <h2>Order {order.status}</h2>
          <div className="muted small">Order id: {order._id}</div>
          {['quoted', 'awaiting_funds', 'running'].includes(order.status) && !runtime
            ? <div className="progress-text"><Skeleton width={220} height={14} /></div>
            : runtime?.stage && <div className="progress-text">{runtime.stage} ({runtime.done || 0}/{runtime.total || 0})</div>}
          <ul className="results">
            {(order.results || []).map((result, index) => (
              <li key={index} className={result.status === 'logged_in' ? 'ok' : 'bad'}>
                {result.country} {result.phone || ''} - {result.status}{result.error ? `: ${result.error}` : ''}
              </li>
            ))}
          </ul>
          {['running', 'quoted'].includes(order.status) && (
            <div className="actions">
              <button className="ghost" onClick={cancelOrder}>Cancel order</button>
            </div>
          )}
        </section>
      )}

      {notice && (
        <div className="notice-wrap">
          {notice.kind === 'funds' ? (
            <div className="notice card">
              <div className="notice-head">
                <strong>Funding required</strong>
                <button className="ghost" onClick={() => setNotice(null)}>Dismiss</button>
              </div>
              {(notice.quote.requiresFunding || []).map((funding) => {
                const botLink = PROVIDER_BOT_LINKS[funding.provider];
                return (
                  <div key={funding.provider} className="funding-item">
                    <div className="alert error">
                      <div>
                        Insufficient balance, you need{' '}
                        <strong>{money(funding.amount)}</strong> more to complete this purchase.
                      </div>
                      {botLink && (
                        <div style={{ marginTop: 6 }}>
                          Open this bot ({' '}
                          <a href={botLink} target="_blank" rel="noopener noreferrer">{botLink.replace('https://', '')}</a>
                          {' '}) to topup your account balance and try again.
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="notice card">
              <div className="notice-head">
                <strong>Stock shortfall</strong>
                <button
                  className="ghost"
                  onClick={() => {
                    dismissedShortfallRef.current = shortfallSignature(notice.shortfalls);
                    setNotice(null);
                  }}
                >
                  Dismiss
                </button>
              </div>
              {(notice.shortfalls || []).map((shortfall) => (
                <div key={shortfall.country} className="shortfall">
                  <div className="alert warn">
                    {shortfall.name} ({shortfall.country}) short by {shortfall.missing}. MaxTG {shortfall.available.maxtg}, EliteTG {shortfall.available.elitetg}.
                  </div>
                  {shortfall.suggestions?.length > 0 && (
                    <div className="suggestions">
                      <span className="muted small">Suggested alternatives:</span>
                      {shortfall.suggestions.map((suggestion) => (
                        <button
                          key={suggestion.countryCode}
                          className="chip"
                          onClick={() => {
                            const index = items.findIndex((row) => row.country === shortfall.country);
                            if (index >= 0) applySuggestion(index, suggestion.countryCode);
                          }}
                        >
                          <img className="chip-flag" src={countryFlag(suggestion.countryCode)} alt="" />
                          {countryName(suggestion.countryCode)} — {money(suggestion.price)}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
