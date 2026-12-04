import { PROVIDER_IDS } from '../config.js';
import { providerMeta } from '../providers/index.js';
import { getStocks, getBalances, fallbackPrice } from './providerService.js';
import { suggestCountries, profileFor } from './countryAffinity.js';

function label(providerId) {
  return providerMeta(providerId)?.label || providerId;
}

function round2(value) {
  return Math.round(Number(value || 0) * 100) / 100;
}

function normalizeItems(items) {
  const merged = new Map();
  for (const item of Array.isArray(items) ? items : []) {
    const country = String(item?.country || '').trim().toUpperCase();
    const quantity = Math.floor(Number(item?.quantity) || 0);
    if (!country || quantity <= 0) continue;
    merged.set(country, (merged.get(country) || 0) + quantity);
  }
  return [...merged.entries()].map(([country, quantity]) => ({ country, quantity }));
}

function entryFor(stock, country) {
  const entry = stock?.byCode?.[country];
  return {
    available: Number(entry?.available || 0),
    price: Number(entry?.price || 0) || fallbackPrice(),
  };
}

function determineOrder(avail, quantity, forcedProvider) {
  const other = PROVIDER_IDS.filter((id) => id !== forcedProvider);
  if (forcedProvider) return [forcedProvider, ...other];
  const covering = PROVIDER_IDS.filter((id) => avail[id].available >= quantity);
  if (covering.length) {
    covering.sort((a, b) => avail[a].price - avail[b].price || avail[b].available - avail[a].available);
    const preferred = covering[0];
    return [preferred, ...PROVIDER_IDS.filter((id) => id !== preferred)];
  }
  const ranked = [...PROVIDER_IDS].sort((a, b) => avail[b].available - avail[a].available || avail[a].price - avail[b].price);
  return ranked;
}

function residualCandidates(stocks, excludeCode) {
  const byCode = new Map();
  for (const providerId of PROVIDER_IDS) {
    for (const entry of stocks[providerId]?.entries || []) {
      if (entry.countryCode === excludeCode) continue;
      if (entry.available <= 0) continue;
      const current = byCode.get(entry.countryCode) || { countryCode: entry.countryCode, available: 0, price: entry.price };
      current.available += entry.available;
      if (!current.price && entry.price) current.price = entry.price;
      byCode.set(entry.countryCode, current);
    }
  }
  return [...byCode.values()];
}

export async function buildQuote({ items, autoProvider = true, forcedProvider = null } = {}) {
  const requested = normalizeItems(items);
  const warnings = [];

  if (!requested.length) {
    return {
      ok: false,
      error: 'no_items',
      message: 'Add at least one country with a quantity.',
      requested: [],
      allocation: [],
      providers: [],
      totalCost: 0,
      canProceed: false,
    };
  }

  const forced = autoProvider ? null : PROVIDER_IDS.find((id) => id === forcedProvider) || null;
  // Fetch stocks and balances in parallel — balances don't depend on the allocation.
  const stocksPromise = getStocks();
  const balancesPromise = getBalances();
  const stocks = await stocksPromise;

  for (const providerId of PROVIDER_IDS) {
    const stock = stocks[providerId];
    if (!stock.keySet) {
      warnings.push({ code: 'no_api_key', level: forced === providerId ? 'error' : 'info', provider: providerId, message: `${label(providerId)} API key is not set.` });
    } else if (stock.error) {
      warnings.push({ code: 'stock_unavailable', level: 'warn', provider: providerId, message: `${label(providerId)} stock lookup failed: ${stock.error}` });
    }
  }

  if (forced && !stocks[forced]?.keySet) {
    return {
      ok: false,
      error: 'forced_provider_key_missing',
      message: `${label(forced)} is selected but its API key is not set.`,
      requested,
      allocation: [],
      providers: [],
      totalCost: 0,
      canProceed: false,
    };
  }

  const allocation = [];
  const shortfalls = [];
  const providerTotals = PROVIDER_IDS.reduce((acc, id) => {
    acc[id] = { cost: 0, quantity: 0, primaryCost: 0, fillupCost: 0 };
    return acc;
  }, {});

  for (const item of requested) {
    const avail = PROVIDER_IDS.reduce((acc, id) => {
      acc[id] = entryFor(stocks[id], item.country);
      return acc;
    }, {});

    const order = determineOrder(avail, item.quantity, forced);
    let remaining = item.quantity;
    let primaryAssigned = false;

    for (const providerId of order) {
      if (remaining <= 0) break;
      const take = Math.min(remaining, avail[providerId].available);
      if (take <= 0) continue;
      const role = primaryAssigned ? 'fillup' : 'primary';
      const cost = round2(take * avail[providerId].price);
      allocation.push({
        provider: providerId,
        providerLabel: label(providerId),
        country: item.country,
        quantity: take,
        unitPrice: avail[providerId].price,
        totalCost: cost,
        role,
      });
      providerTotals[providerId].cost = round2(providerTotals[providerId].cost + cost);
      providerTotals[providerId].quantity += take;
      if (role === 'primary') providerTotals[providerId].primaryCost = round2(providerTotals[providerId].primaryCost + cost);
      else providerTotals[providerId].fillupCost = round2(providerTotals[providerId].fillupCost + cost);
      primaryAssigned = true;
      remaining -= take;
    }

    const fulfilled = item.quantity - remaining;
    if (remaining > 0) {
      const referencePrice = avail[order[0]]?.price || fallbackPrice();
      const suggestions = suggestCountries(item.country, residualCandidates(stocks, item.country), 5, referencePrice);
      shortfalls.push({
        country: item.country,
        name: profileFor(item.country).name,
        requested: item.quantity,
        fulfilled,
        missing: remaining,
        available: { maxtg: avail.maxtg.available, elitetg: avail.elitetg.available },
        suggestions,
      });
    }
  }

  const balances = await balancesPromise;
  const providers = PROVIDER_IDS.map((providerId) => {
    const totals = providerTotals[providerId];
    const balanceState = balances[providerId];
    const sufficient = balanceState.ok ? Number(balanceState.balance) >= totals.cost : false;
    const shortfallAmount = balanceState.ok ? Math.max(0, round2(totals.cost - Number(balanceState.balance))) : null;
    return {
      provider: providerId,
      label: label(providerId),
      keySet: Boolean(stocks[providerId]?.keySet),
      balance: balanceState.ok ? Number(balanceState.balance) : null,
      balanceOk: balanceState.ok,
      balanceError: balanceState.error,
      cost: round2(totals.cost),
      quantity: totals.quantity,
      primaryCost: round2(totals.primaryCost),
      fillupCost: round2(totals.fillupCost),
      sufficient,
      shortfallAmount,
    };
  });

  const totalCost = round2(providers.reduce((sum, provider) => sum + provider.cost, 0));
  const totalQuantity = requested.reduce((sum, item) => sum + item.quantity, 0);
  const fulfilledQuantity = allocation.reduce((sum, row) => sum + row.quantity, 0);
  const missingQuantity = totalQuantity - fulfilledQuantity;

  const requiresFunding = providers
    .filter((provider) => provider.cost > 0 && (!provider.balanceOk || !provider.sufficient))
    .map((provider) => {
      const isFillupOnly = provider.primaryCost === 0 && provider.fillupCost > 0;
      return {
        provider: provider.provider,
        label: provider.label,
        amount: provider.shortfallAmount,
        balance: provider.balance,
        cost: provider.cost,
        fillupCost: provider.fillupCost,
        primaryCost: provider.primaryCost,
        kind: isFillupOnly ? 'borrowed_quota' : 'insufficient',
        balanceError: provider.balanceError,
      };
    });

  for (const funding of requiresFunding) {
    if (funding.kind === 'borrowed_quota') {
      warnings.push({
        code: 'borrowed_quota_funding',
        level: 'error',
        provider: funding.provider,
        message: `${funding.label} supplied the top-up quota but its balance cannot cover ${funding.fillupCost.toFixed(2)} USD. Fund ${funding.label} to proceed.`,
      });
    } else {
      warnings.push({
        code: 'insufficient_funds',
        level: 'error',
        provider: funding.provider,
        message: `short by ${(funding.amount ?? 0).toFixed(2)} USD for this purchase`,
      });
    }
  }

  for (const shortfall of shortfalls) {
    warnings.push({
      code: 'insufficient_stock',
      level: 'warn',
      message: `${shortfall.name} (${shortfall.country}) is short by ${shortfall.missing}. ${shortfall.available.maxtg} on MaxTG, ${shortfall.available.elitetg} on EliteTG.`,
    });
  }

  const canProceed = fulfilledQuantity > 0 && requiresFunding.length === 0;

  return {
    ok: true,
    requested,
    allocation,
    providers,
    totalCost,
    totalQuantity,
    fulfilledQuantity,
    missingQuantity,
    shortfalls,
    warnings,
    requiresFunding,
    canProceed,
    autoProvider,
    forcedProvider: forced,
    checkedAt: new Date().toISOString(),
  };
}
