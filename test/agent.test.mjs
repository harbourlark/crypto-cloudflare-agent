import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALL_EXCHANGES,
} from '../dist/types.js';
import {
  EXCHANGE_DESCRIPTORS,
  isExchangeId,
  isValidEvmAddress,
  normalizeBase,
} from '../dist/exchanges.js';
import {
  applyPriceUpdate,
  createAlert,
  createInitialState,
  DEFAULT_WATCHLIST,
  evaluateAlerts,
  isAlertDirection,
  isAlertHit,
  normaliseWatchlist,
} from '../dist/state.js';
import {
  computeOrderBookImbalance,
  rankFundingExtremes,
  summariseCrossExchangeSpread,
} from '../dist/analytics.js';

test('ALL_EXCHANGES covers all 10 active Siebly SDKs', () => {
  assert.equal(ALL_EXCHANGES.length, 10);
  assert.equal(EXCHANGE_DESCRIPTORS.length, 10);
  for (const id of [
    'hyperliquid',
    'binance',
    'bybit',
    'okx',
    'bitget',
    'kucoin',
    'gateio',
    'coinbase',
    'kraken',
    'htx',
  ]) {
    assert.ok(isExchangeId(id), `expected ${id} to be a valid ExchangeId`);
  }
  assert.equal(isExchangeId('unknown'), false);
});

test('normalizeBase strips quote suffixes and whitespace', () => {
  assert.equal(normalizeBase('  btc-usdt '), 'BTC');
  assert.equal(normalizeBase('eth_usd'), 'ETH');
  assert.equal(normalizeBase('sol-perp'), 'SOL');
  assert.equal(normalizeBase('HYPE/USDC'), 'HYPE');
  assert.equal(normalizeBase('   '), '');
});

test('isValidEvmAddress accepts 40-hex 0x addresses and rejects malformed inputs', () => {
  assert.equal(isValidEvmAddress('0xdfc24b077bc1425ad1dea75bcb6f8158e10df303'), true);
  assert.equal(isValidEvmAddress('0xDFC24B077BC1425AD1DEA75BCB6F8158E10DF303'), true);
  assert.equal(isValidEvmAddress('0x1234'), false);
  assert.equal(isValidEvmAddress('dfc24b077bc1425ad1dea75bcb6f8158e10df303'), false);
});

test('createInitialState clones default watchlist with null polling state', () => {
  const state = createInitialState();
  assert.deepEqual(state.watchlist, [...DEFAULT_WATCHLIST]);
  assert.deepEqual(state.prices, []);
  assert.deepEqual(state.lastTriggered, []);
  assert.equal(state.pollingIntervalSeconds, null);
  assert.equal(state.lastUpdatedAt, null);
  assert.equal(state.lastError, null);
});

test('normaliseWatchlist uppercases, strips quotes, deduplicates, and drops blanks', () => {
  assert.deepEqual(normaliseWatchlist(['btc-usdt', 'BTC', ' eth_usd ', '', '   ', 'hype']), [
    'BTC',
    'ETH',
    'HYPE',
  ]);
});

test('isAlertDirection validates above and below only', () => {
  assert.equal(isAlertDirection('above'), true);
  assert.equal(isAlertDirection('below'), true);
  assert.equal(isAlertDirection('equal'), false);
});

test('createAlert normalises coin and rejects invalid targetPrice or blank coin', () => {
  const now = new Date('2026-12-21T12:00:00.000Z');
  const alert = createAlert('eth-usdt', 'above', 4200, now);
  assert.equal(alert.coin, 'ETH');
  assert.equal(alert.direction, 'above');
  assert.equal(alert.targetPrice, 4200);
  assert.equal(alert.createdAt, '2026-12-21T12:00:00.000Z');
  assert.ok(alert.id.length > 0);

  assert.throws(() => createAlert('BTC', 'above', 0), /positive number/);
  assert.throws(() => createAlert('BTC', 'below', -10), /positive number/);
  assert.throws(() => createAlert('   ', 'above', 100), /Coin is required/);
});

test('isAlertHit and evaluateAlerts fire crossed one-shot alerts only', () => {
  const a1 = createAlert('BTC', 'above', 90_000);
  const a2 = createAlert('ETH', 'below', 3_000);
  const a3 = createAlert('SOL', 'above', 500);
  assert.equal(isAlertHit(a1, 90_000), true);
  assert.equal(isAlertHit(a1, 89_999), false);
  assert.equal(isAlertHit(a2, 2_950), true);

  const now = new Date('2026-12-21T12:05:00.000Z');
  const hits = evaluateAlerts([a1, a2, a3], { BTC: '91250.5', ETH: 2999, SOL: '200' }, now);
  assert.equal(hits.length, 2);
  assert.deepEqual(
    hits.map((h) => [h.coin, h.observedPrice, h.triggeredAt]),
    [
      ['BTC', 91250.5, '2026-12-21T12:05:00.000Z'],
      ['ETH', 2999, '2026-12-21T12:05:00.000Z'],
    ],
  );
});

test('applyPriceUpdate clears lastError and caps lastTriggered to 20 items', () => {
  const base = { ...createInitialState(), lastError: 'temporary upstream error' };
  const batch = Array.from({ length: 25 }, (_, i) => ({
    ...createAlert('BTC', 'above', 50_000 + i),
    observedPrice: 95_000,
    triggeredAt: '2026-12-21T12:10:00.000Z',
  }));
  const next = applyPriceUpdate(
    base,
    [{ coin: 'BTC', midPrice: 95_000, fundingRate1h: 0.0001, markPrice: 95_001 }],
    batch,
    new Date('2026-12-21T12:10:00.000Z'),
  );
  assert.equal(next.lastError, null);
  assert.equal(next.lastTriggered.length, 20);
  assert.equal(next.lastUpdatedAt, '2026-12-21T12:10:00.000Z');
});

test('summariseCrossExchangeSpread identifies best bid/ask, tightest/widest spread, and dispersion', () => {
  const summary = summariseCrossExchangeSpread({
    symbol: 'BTC',
    tickers: [
      {
        exchange: 'hyperliquid',
        market: 'BTC-PERP',
        symbol: 'BTC',
        bestBid: 99_990,
        bestAsk: 100_010,
        midPrice: 100_000,
        spreadBps: 2.0,
        latencyMs: 42,
      },
      {
        exchange: 'binance',
        market: 'BTCUSDT',
        symbol: 'BTC',
        bestBid: 100_005,
        bestAsk: 100_015,
        midPrice: 100_010,
        spreadBps: 1.0,
        latencyMs: 35,
      },
      {
        exchange: 'coinbase',
        market: 'BTC-USD',
        symbol: 'BTC',
        bestBid: 99_960,
        bestAsk: 100_040,
        midPrice: 100_000,
        spreadBps: 8.0,
        latencyMs: 60,
      },
    ],
    errors: [{ exchange: 'htx', message: 'timeout' }],
  });

  assert.equal(summary.venueCount, 3);
  assert.equal(summary.bestBidVenue?.exchange, 'binance');
  assert.equal(summary.bestAskVenue?.exchange, 'hyperliquid');
  assert.equal(summary.tightestSpreadVenue?.exchange, 'binance');
  assert.equal(summary.widestSpreadVenue?.exchange, 'coinbase');
  assert.equal(summary.crossVenueDispersionBps, 1);
  assert.equal(summary.errors.length, 1);
});

test('summariseCrossExchangeSpread handles empty tickers cleanly', () => {
  const summary = summariseCrossExchangeSpread({
    symbol: 'ETH',
    tickers: [],
    errors: [{ exchange: 'binance', message: 'offline' }],
  });
  assert.equal(summary.venueCount, 0);
  assert.equal(summary.bestBidVenue, null);
  assert.equal(summary.bestAskVenue, null);
  assert.equal(summary.crossVenueDispersionBps, null);
});

test('rankFundingExtremes filters by 24h volume and separates positive/negative extremes', () => {
  const rows = [
    {
      coin: 'BTC',
      markPrice: 100_000,
      oraclePrice: 100_000,
      midPrice: 100_000,
      fundingRate1h: 0.0002,
      fundingRateAnnualisedPct: 175.2,
      openInterest: 10_000,
      dayNotionalVolumeUsd: 500_000_000,
    },
    {
      coin: 'HYPE',
      markPrice: 25,
      oraclePrice: 25,
      midPrice: 25,
      fundingRate1h: 0.0005,
      fundingRateAnnualisedPct: 438,
      openInterest: 5_000_000,
      dayNotionalVolumeUsd: 200_000_000,
    },
    {
      coin: 'SOL',
      markPrice: 200,
      oraclePrice: 200,
      midPrice: 200,
      fundingRate1h: -0.0003,
      fundingRateAnnualisedPct: -262.8,
      openInterest: 100_000,
      dayNotionalVolumeUsd: 150_000_000,
    },
    {
      coin: 'ILLIQUID',
      markPrice: 1,
      oraclePrice: 1,
      midPrice: 1,
      fundingRate1h: 0.01,
      fundingRateAnnualisedPct: 8760,
      openInterest: 100,
      dayNotionalVolumeUsd: 50_000,
    },
  ];

  const ranked = rankFundingExtremes(rows, { minDayVolumeUsd: 1_000_000, limit: 2 });
  assert.equal(ranked.qualifiedCount, 3);
  assert.deepEqual(
    ranked.topPositive.map((r) => r.coin),
    ['HYPE', 'BTC'],
  );
  assert.deepEqual(
    ranked.topNegative.map((r) => r.coin),
    ['SOL'],
  );
  assert.equal(ranked.averageAnnualisedPct, 116.8);
});

test('rankFundingExtremes returns empty summary when no coins pass volume threshold', () => {
  const ranked = rankFundingExtremes([], { minDayVolumeUsd: 5_000_000, limit: 5 });
  assert.equal(ranked.qualifiedCount, 0);
  assert.equal(ranked.averageAnnualisedPct, null);
  assert.deepEqual(ranked.topPositive, []);
  assert.deepEqual(ranked.topNegative, []);
});

test('computeOrderBookImbalance computes notional ratio and volume-weighted mid price', () => {
  const imbalance = computeOrderBookImbalance(
    {
      coin: 'ETH',
      bids: [
        { price: 3000, size: 10 },
        { price: 2999, size: 10 },
      ],
      asks: [
        { price: 3002, size: 5 },
        { price: 3003, size: 5 },
      ],
      bestBid: 3000,
      bestAsk: 3002,
      spreadBps: 6.66,
      timestampMs: 1_700_000_000_000,
    },
    2,
  );
  assert.equal(imbalance.coin, 'ETH');
  assert.equal(imbalance.levelsUsed, 2);
  assert.equal(imbalance.bidNotionalUsd, 59990);
  assert.equal(imbalance.askNotionalUsd, 30025);
  assert.ok(imbalance.imbalanceRatio > 0.3 && imbalance.imbalanceRatio < 0.35);
  // Weighted mid: (3000 * 5 + 3002 * 10) / 15 = 3001.3333...
  assert.ok(
    imbalance.weightedMidPrice !== null && Math.abs(imbalance.weightedMidPrice - 3001.3333) < 0.01,
  );
});

test('computeOrderBookImbalance handles empty books safely', () => {
  const imbalance = computeOrderBookImbalance({
    coin: 'SOL',
    bids: [],
    asks: [],
    bestBid: null,
    bestAsk: null,
    spreadBps: null,
    timestampMs: 1_700_000_000_000,
  });
  assert.equal(imbalance.levelsUsed, 0);
  assert.equal(imbalance.imbalanceRatio, 0);
  assert.equal(imbalance.weightedMidPrice, null);
});

test('formatExchangeError turns plain-object SDK rejections into readable messages', async () => {
  const { formatExchangeError } = await import('../dist/errors.js');
  assert.equal(formatExchangeError({ code: -1121, message: 'Invalid symbol.', body: { code: -1121 } }), 'Invalid symbol.');
  assert.equal(
    formatExchangeError({ code: 400, message: 'Bad Request', body: { code: '40034', msg: 'Parameter X does not exist' } }),
    'Parameter X does not exist',
  );
  assert.equal(
    formatExchangeError({ code: 200, message: 'OK', body: { status: 'error', 'err-msg': 'invalid symbol' } }),
    'invalid symbol',
  );
  assert.equal(formatExchangeError({ code: '51001', msg: 'Instrument ID does not exist.' }), 'Instrument ID does not exist.');
  assert.equal(formatExchangeError(new Error('rows is not iterable')), 'rows is not iterable');
  assert.equal(formatExchangeError('boom'), 'boom');
});

test('Hyperliquid symbol helpers label spot, outcome and HIP-3 markets', async () => {
  const { hyperliquidHip3Dex, hyperliquidMarketLabel, isHyperliquidSpotCoin } = await import('../dist/symbols.js');
  assert.equal(isHyperliquidSpotCoin('PURR/USDC'), true);
  assert.equal(isHyperliquidSpotCoin('@107'), true);
  assert.equal(isHyperliquidSpotCoin('kPEPE'), false);
  assert.equal(hyperliquidMarketLabel('kPEPE'), 'kPEPE-PERP');
  assert.equal(hyperliquidMarketLabel('@107'), '@107');
  assert.equal(hyperliquidHip3Dex('xyz:TSLA'), 'xyz');
  assert.equal(hyperliquidHip3Dex('BTC'), null);
});
