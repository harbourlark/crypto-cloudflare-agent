import type {
  CompareTickersResult,
  CrossExchangeSpreadSummary,
  ExchangeTicker,
  FundingExtremesSummary,
  HyperliquidFundingRow,
  HyperliquidL2Book,
  OrderBookImbalance,
} from './types.js';

/**
 * Summarise best bid, best ask, tightest/widest spreads, and cross-venue mid dispersion
 * across a multi-exchange ticker comparison result.
 */
export function summariseCrossExchangeSpread(
  result: CompareTickersResult,
): CrossExchangeSpreadSummary {
  const valid = result.tickers.filter(
    (t) =>
      Number.isFinite(t.bestBid) &&
      Number.isFinite(t.bestAsk) &&
      Number.isFinite(t.midPrice) &&
      t.midPrice > 0,
  );

  if (valid.length === 0) {
    return {
      symbol: result.symbol,
      venueCount: 0,
      bestBidVenue: null,
      bestAskVenue: null,
      tightestSpreadVenue: null,
      widestSpreadVenue: null,
      crossVenueDispersionBps: null,
      errors: [...result.errors],
    };
  }

  let bestBidVenue: ExchangeTicker = valid[0];
  let bestAskVenue: ExchangeTicker = valid[0];
  let tightestSpreadVenue: ExchangeTicker = valid[0];
  let widestSpreadVenue: ExchangeTicker = valid[0];
  let minMid = valid[0].midPrice;
  let maxMid = valid[0].midPrice;

  for (let i = 1; i < valid.length; i++) {
    const t = valid[i];
    if (t.bestBid > bestBidVenue.bestBid) bestBidVenue = t;
    if (t.bestAsk < bestAskVenue.bestAsk) bestAskVenue = t;
    if (t.spreadBps < tightestSpreadVenue.spreadBps) tightestSpreadVenue = t;
    if (t.spreadBps > widestSpreadVenue.spreadBps) widestSpreadVenue = t;
    if (t.midPrice < minMid) minMid = t.midPrice;
    if (t.midPrice > maxMid) maxMid = t.midPrice;
  }

  const crossVenueDispersionBps =
    valid.length > 1 && minMid > 0
      ? Number((((maxMid - minMid) / minMid) * 10_000).toFixed(2))
      : 0;

  return {
    symbol: result.symbol,
    venueCount: valid.length,
    bestBidVenue,
    bestAskVenue,
    tightestSpreadVenue,
    widestSpreadVenue,
    crossVenueDispersionBps,
    errors: [...result.errors],
  };
}

/**
 * Filter Hyperliquid perpetual funding rows by 24h notional volume and return
 * the highest positive and deepest negative funding extremes.
 */
export function rankFundingExtremes(
  rows: readonly HyperliquidFundingRow[],
  options: { minDayVolumeUsd?: number; limit?: number } = {},
): FundingExtremesSummary {
  const minDayVolumeUsd =
    options.minDayVolumeUsd !== undefined && Number.isFinite(options.minDayVolumeUsd)
      ? Math.max(0, options.minDayVolumeUsd)
      : 1_000_000;
  const limit = Math.min(50, Math.max(1, Math.trunc(options.limit ?? 5)));

  const qualified = rows.filter(
    (r) =>
      Number.isFinite(r.fundingRate1h) &&
      Number.isFinite(r.dayNotionalVolumeUsd) &&
      r.dayNotionalVolumeUsd >= minDayVolumeUsd,
  );

  if (qualified.length === 0) {
    return {
      minDayVolumeUsd,
      qualifiedCount: 0,
      averageAnnualisedPct: null,
      topPositive: [],
      topNegative: [],
    };
  }

  const avg =
    qualified.reduce((sum, r) => sum + r.fundingRateAnnualisedPct, 0) / qualified.length;

  const topPositive = qualified
    .filter((r) => r.fundingRate1h > 0)
    .sort((a, b) => b.fundingRate1h - a.fundingRate1h)
    .slice(0, limit);

  const topNegative = qualified
    .filter((r) => r.fundingRate1h < 0)
    .sort((a, b) => a.fundingRate1h - b.fundingRate1h)
    .slice(0, limit);

  return {
    minDayVolumeUsd,
    qualifiedCount: qualified.length,
    averageAnnualisedPct: Number(avg.toFixed(4)),
    topPositive,
    topNegative,
  };
}

/**
 * Compute top-N bid/ask notional volume imbalance in [-1, 1] and top-of-book
 * volume-weighted mid price for a Hyperliquid L2 order book.
 */
export function computeOrderBookImbalance(
  book: HyperliquidL2Book,
  levels = 10,
): OrderBookImbalance {
  const depth = Math.max(1, Math.trunc(levels));
  const bids = book.bids.slice(0, depth);
  const asks = book.asks.slice(0, depth);
  const levelsUsed = Math.max(bids.length, asks.length);

  const bidNotionalUsd = bids.reduce((sum, l) => sum + l.price * l.size, 0);
  const askNotionalUsd = asks.reduce((sum, l) => sum + l.price * l.size, 0);
  const totalNotional = bidNotionalUsd + askNotionalUsd;

  const imbalanceRatio =
    totalNotional > 0
      ? Number(((bidNotionalUsd - askNotionalUsd) / totalNotional).toFixed(4))
      : 0;

  let weightedMidPrice: number | null = null;
  const topBid = bids[0];
  const topAsk = asks[0];
  if (topBid && topAsk && topBid.size + topAsk.size > 0) {
    weightedMidPrice =
      (topBid.price * topAsk.size + topAsk.price * topBid.size) / (topBid.size + topAsk.size);
  }

  return {
    coin: book.coin,
    levelsUsed,
    bidNotionalUsd: Number(bidNotionalUsd.toFixed(2)),
    askNotionalUsd: Number(askNotionalUsd.toFixed(2)),
    imbalanceRatio,
    weightedMidPrice,
  };
}
