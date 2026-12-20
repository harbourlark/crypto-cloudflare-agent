import {
  RestClient as HyperliquidClient,
  WebsocketClient as HyperliquidWebsocketClient,
  type AllMidsResponse,
  type DefaultLogger,
  type PerpPosition,
  type WebsocketMessageEvent,
} from '@siebly/hyperliquid-api';
import { MainClient as BinanceClient } from 'binance';
import { RestClientV5 as BybitClient } from 'bybit-api';
import { RestClient as OkxClient } from 'okx-api';
import { RestClientV2 as BitgetClient } from 'bitget-api';
import { SpotClient as KucoinSpotClient } from 'kucoin-api';
import { RestClient as GateClient } from 'gateio-api';
import { CBAdvancedTradeClient } from 'coinbase-api';
import { SpotClient as KrakenSpotClient } from '@siebly/kraken-api';
import { SpotClient as HtxSpotClient } from '@siebly/htx-api';
import {
  ALL_EXCHANGES,
  type BookLevel,
  type CompareTickersResult,
  type ExchangeDescriptor,
  type ExchangeId,
  type ExchangeTicker,
  type HyperliquidClearinghouseState,
  type HyperliquidFundingRow,
  type HyperliquidL2Book,
  type NormalizedOrderBook,
} from './types.js';

/**
 * Shared request options for every Siebly REST client. Inside Cloudflare Workers the
 * SDKs' HTTP layer uses fetch, and workerd only accepts the 'no-store' cache mode, so
 * this keeps the same clients working unchanged in Node and in a Durable Object.
 */
const requestOptions = { fetchOptions: { cache: 'no-store' as const } };

export const EXCHANGE_DESCRIPTORS: readonly ExchangeDescriptor[] = [
  { id: 'hyperliquid', name: 'Hyperliquid', sdk: '@siebly/hyperliquid-api', marketFormat: 'BTC-PERP' },
  { id: 'binance', name: 'Binance', sdk: 'binance', marketFormat: 'BTCUSDT' },
  { id: 'bybit', name: 'Bybit', sdk: 'bybit-api', marketFormat: 'BTCUSDT' },
  { id: 'okx', name: 'OKX', sdk: 'okx-api', marketFormat: 'BTC-USDT' },
  { id: 'bitget', name: 'Bitget', sdk: 'bitget-api', marketFormat: 'BTCUSDT' },
  { id: 'kucoin', name: 'KuCoin', sdk: 'kucoin-api', marketFormat: 'BTC-USDT' },
  { id: 'gateio', name: 'Gate.io', sdk: 'gateio-api', marketFormat: 'BTC_USDT' },
  { id: 'coinbase', name: 'Coinbase', sdk: 'coinbase-api', marketFormat: 'BTC-USD' },
  { id: 'kraken', name: 'Kraken', sdk: '@siebly/kraken-api', marketFormat: 'XBTUSD' },
  { id: 'htx', name: 'HTX', sdk: '@siebly/htx-api', marketFormat: 'btcusdt' },
];

// Lazily instantiated per-exchange REST clients (reused across requests in Node and Workers).
let hyperliquidMainnetClient: HyperliquidClient | undefined;
let hyperliquidTestnetClient: HyperliquidClient | undefined;
let binanceClient: BinanceClient | undefined;
let bybitClient: BybitClient | undefined;
let okxClient: OkxClient | undefined;
let bitgetClient: BitgetClient | undefined;
let kucoinClient: KucoinSpotClient | undefined;
let gateClient: GateClient | undefined;
let coinbaseClient: CBAdvancedTradeClient | undefined;
let krakenClient: KrakenSpotClient | undefined;
let htxClient: HtxSpotClient | undefined;

function getHyperliquidClient(testnet = false): HyperliquidClient {
  if (testnet) {
    hyperliquidTestnetClient ??= new HyperliquidClient({ testnet: true }, requestOptions);
    return hyperliquidTestnetClient;
  }
  hyperliquidMainnetClient ??= new HyperliquidClient({ testnet: false }, requestOptions);
  return hyperliquidMainnetClient;
}

function getBinanceClient(): BinanceClient {
  binanceClient ??= new BinanceClient({}, requestOptions);
  return binanceClient;
}

function getBybitClient(): BybitClient {
  bybitClient ??= new BybitClient({}, requestOptions);
  return bybitClient;
}

function getOkxClient(): OkxClient {
  okxClient ??= new OkxClient({}, requestOptions);
  return okxClient;
}

function getBitgetClient(): BitgetClient {
  bitgetClient ??= new BitgetClient({}, requestOptions);
  return bitgetClient;
}

function getKucoinClient(): KucoinSpotClient {
  kucoinClient ??= new KucoinSpotClient({}, requestOptions);
  return kucoinClient;
}

function getGateClient(): GateClient {
  gateClient ??= new GateClient({}, requestOptions);
  return gateClient;
}

function getCoinbaseClient(): CBAdvancedTradeClient {
  coinbaseClient ??= new CBAdvancedTradeClient({}, requestOptions);
  return coinbaseClient;
}

function getKrakenClient(): KrakenSpotClient {
  krakenClient ??= new KrakenSpotClient({}, requestOptions);
  return krakenClient;
}

function getHtxClient(): HtxSpotClient {
  htxClient ??= new HtxSpotClient({}, requestOptions);
  return htxClient;
}

export function isExchangeId(value: string): value is ExchangeId {
  return (ALL_EXCHANGES as readonly string[]).includes(value);
}

export function normalizeBase(symbol: string): string {
  return symbol
    .trim()
    .toUpperCase()
    .replace(/[-/_]?(USDT|USDC|USD|PERP)$/, '');
}

function clampPositiveInt(value: number, fallback: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

function parseTupleLevels(rows: ReadonlyArray<ReadonlyArray<string | number>>): BookLevel[] {
  const levels: BookLevel[] = [];
  for (const row of rows) {
    const price = Number(row[0]);
    const size = Number(row[1]);
    if (Number.isFinite(price) && Number.isFinite(size) && price > 0 && size > 0) {
      levels.push({ price, size });
    }
  }
  return levels;
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

export async function fetchExchangeOrderBook(
  exchange: ExchangeId,
  rawSymbol: string,
  depth = 10,
): Promise<NormalizedOrderBook> {
  const base = normalizeBase(rawSymbol);
  if (!base) {
    throw new Error('Symbol is required');
  }
  const safeDepth = clampPositiveInt(depth, 10, 1, 100);
  const started = performance.now();

  switch (exchange) {
    case 'hyperliquid': {
      const book = await getHyperliquidClient().getOrderBook({ coin: base });
      if (!book || !book.levels) {
        throw new Error(`No order book returned for ${base} on Hyperliquid`);
      }
      const [rawBids, rawAsks] = book.levels;
      return {
        exchange,
        market: `${base}-PERP`,
        symbol: base,
        bids: rawBids.slice(0, safeDepth).map((l) => ({ price: Number(l.px), size: Number(l.sz) })),
        asks: rawAsks.slice(0, safeDepth).map((l) => ({ price: Number(l.px), size: Number(l.sz) })),
        latencyMs: Math.round(performance.now() - started),
        timestampMs: Date.now(),
      };
    }

    case 'binance': {
      const market = `${base}USDT`;
      const book = await getBinanceClient().getOrderBook({ symbol: market, limit: safeDepth });
      return {
        exchange,
        market,
        symbol: base,
        bids: parseTupleLevels(book.bids).slice(0, safeDepth),
        asks: parseTupleLevels(book.asks).slice(0, safeDepth),
        latencyMs: Math.round(performance.now() - started),
        timestampMs: Date.now(),
      };
    }

    case 'bybit': {
      const market = `${base}USDT`;
      const res = await getBybitClient().getOrderbook({
        category: 'spot',
        symbol: market,
        limit: safeDepth,
      });
      return {
        exchange,
        market,
        symbol: base,
        bids: parseTupleLevels(res.result.b).slice(0, safeDepth),
        asks: parseTupleLevels(res.result.a).slice(0, safeDepth),
        latencyMs: Math.round(performance.now() - started),
        timestampMs: Date.now(),
      };
    }

    case 'okx': {
      const market = `${base}-USDT`;
      const books = await getOkxClient().getOrderBook({ instId: market, sz: String(safeDepth) });
      const first = books[0];
      if (!first) {
        throw new Error(`No order book returned for ${market} on OKX`);
      }
      return {
        exchange,
        market,
        symbol: base,
        bids: parseTupleLevels(first.bids).slice(0, safeDepth),
        asks: parseTupleLevels(first.asks).slice(0, safeDepth),
        latencyMs: Math.round(performance.now() - started),
        timestampMs: Date.now(),
      };
    }

    case 'bitget': {
      const market = `${base}USDT`;
      const res = await getBitgetClient().getSpotOrderBookDepth({
        symbol: market,
        type: 'step0',
        limit: String(safeDepth),
      });
      return {
        exchange,
        market,
        symbol: base,
        bids: parseTupleLevels(res.data.bids).slice(0, safeDepth),
        asks: parseTupleLevels(res.data.asks).slice(0, safeDepth),
        latencyMs: Math.round(performance.now() - started),
        timestampMs: Date.now(),
      };
    }

    case 'kucoin': {
      const market = `${base}-USDT`;
      const res = await getKucoinClient().getOrderBookLevel100({ symbol: market });
      return {
        exchange,
        market,
        symbol: base,
        bids: parseTupleLevels(res.data.bids).slice(0, safeDepth),
        asks: parseTupleLevels(res.data.asks).slice(0, safeDepth),
        latencyMs: Math.round(performance.now() - started),
        timestampMs: Date.now(),
      };
    }

    case 'gateio': {
      const market = `${base}_USDT`;
      const book = await getGateClient().getSpotOrderBook({
        currency_pair: market,
        limit: safeDepth,
      });
      return {
        exchange,
        market,
        symbol: base,
        bids: parseTupleLevels(book.bids).slice(0, safeDepth),
        asks: parseTupleLevels(book.asks).slice(0, safeDepth),
        latencyMs: Math.round(performance.now() - started),
        timestampMs: Date.now(),
      };
    }

    case 'coinbase': {
      const market = `${base}-USD`;
      const res = await getCoinbaseClient().getPublicProductBook({
        product_id: market,
        limit: safeDepth,
      });
      return {
        exchange,
        market,
        symbol: base,
        bids: res.pricebook.bids
          .slice(0, safeDepth)
          .map((l) => ({ price: Number(l.price), size: Number(l.size) })),
        asks: res.pricebook.asks
          .slice(0, safeDepth)
          .map((l) => ({ price: Number(l.price), size: Number(l.size) })),
        latencyMs: Math.round(performance.now() - started),
        timestampMs: Date.now(),
      };
    }

    case 'kraken': {
      const krakenBase = base === 'BTC' ? 'XBT' : base;
      const market = `${krakenBase}USD`;
      const res = await getKrakenClient().getOrderBook({ pair: market, count: safeDepth });
      const pairKey = Object.keys(res.result)[0];
      if (!pairKey) {
        throw new Error(`No order book returned for ${market} on Kraken`);
      }
      const book = res.result[pairKey];
      return {
        exchange,
        market: pairKey,
        symbol: base,
        bids: parseTupleLevels(book.bids).slice(0, safeDepth),
        asks: parseTupleLevels(book.asks).slice(0, safeDepth),
        latencyMs: Math.round(performance.now() - started),
        timestampMs: Date.now(),
      };
    }

    case 'htx': {
      const market = `${base.toLowerCase()}usdt`;
      const res = await getHtxClient().getMarketDepth({ symbol: market, type: 'step0', depth: 20 });
      return {
        exchange,
        market: market.toUpperCase(),
        symbol: base,
        bids: parseTupleLevels(res.tick.bids).slice(0, safeDepth),
        asks: parseTupleLevels(res.tick.asks).slice(0, safeDepth),
        latencyMs: Math.round(performance.now() - started),
        timestampMs: Date.now(),
      };
    }
  }
}

export function bookToTicker(book: NormalizedOrderBook): ExchangeTicker {
  const bestBid = book.bids[0]?.price;
  const bestAsk = book.asks[0]?.price;
  if (bestBid === undefined || bestAsk === undefined) {
    throw new Error(`Empty order book for ${book.market} on ${book.exchange}`);
  }
  const midPrice = (bestBid + bestAsk) / 2;
  return {
    exchange: book.exchange,
    market: book.market,
    symbol: book.symbol,
    bestBid,
    bestAsk,
    midPrice,
    spreadBps: Math.round(((bestAsk - bestBid) / midPrice) * 10_000 * 100) / 100,
    latencyMs: book.latencyMs,
  };
}

export async function fetchTicker(
  exchange: ExchangeId,
  symbol: string,
  timeoutMs = 10_000,
): Promise<ExchangeTicker> {
  const book = await withTimeout(
    fetchExchangeOrderBook(exchange, symbol, 5),
    timeoutMs,
    `${exchange} ticker`,
  );
  return bookToTicker(book);
}

export async function compareTickers(
  rawSymbol: string,
  exchanges: readonly ExchangeId[] = ALL_EXCHANGES,
  timeoutMs = 10_000,
): Promise<CompareTickersResult> {
  const symbol = normalizeBase(rawSymbol);
  if (!symbol) {
    throw new Error('Symbol is required');
  }
  const uniqueExchanges = Array.from(new Set(exchanges));
  if (uniqueExchanges.length === 0) {
    throw new Error('At least one exchange is required');
  }

  const settled = await Promise.allSettled(
    uniqueExchanges.map((ex) => fetchTicker(ex, symbol, timeoutMs)),
  );

  const tickers: ExchangeTicker[] = [];
  const errors: Array<{ exchange: ExchangeId; message: string }> = [];

  settled.forEach((outcome, index) => {
    const exchange = uniqueExchanges[index];
    if (outcome.status === 'fulfilled') {
      tickers.push(outcome.value);
    } else {
      const message =
        outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason);
      errors.push({ exchange, message });
    }
  });

  tickers.sort((a, b) => a.spreadBps - b.spreadBps);
  return { symbol, tickers, errors };
}

// Hyperliquid: funding, mark/oracle prices, L2 depth, clearinghouse state, allMids stream

function toNum(value: string | null | undefined): number {
  if (value === null || value === undefined || value === '') return 0;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function toNullableNum(value: string | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function isValidEvmAddress(address: string): boolean {
  return /^0x[a-fA-F0-9]{40}$/.test(address.trim());
}

/** Live perpetual funding rates with mark, oracle and mid prices, sorted by 24h notional volume. */
export async function fetchHyperliquidFunding(
  coins?: readonly string[],
  limit = 10,
  testnet = false,
): Promise<HyperliquidFundingRow[]> {
  const safeLimit = clampPositiveInt(limit, 10, 1, 200);
  const [meta, contexts] = await getHyperliquidClient(testnet).getPerpAssetContexts();
  const wanted =
    coins && coins.length > 0
      ? new Set(coins.map((c) => normalizeBase(c)).filter((c) => c.length > 0))
      : null;

  const rows: HyperliquidFundingRow[] = [];
  meta.universe.forEach((asset, i) => {
    const ctx = contexts[i];
    if (!ctx) return;
    if (wanted && wanted.size > 0 && !wanted.has(asset.name.toUpperCase())) return;
    const fundingRate1h = Number(ctx.funding);
    rows.push({
      coin: asset.name,
      markPrice: Number(ctx.markPx),
      oraclePrice: Number(ctx.oraclePx),
      midPrice: toNullableNum(ctx.midPx),
      fundingRate1h,
      fundingRateAnnualisedPct: Math.round(fundingRate1h * 24 * 365 * 100 * 100) / 100,
      openInterest: Number(ctx.openInterest),
      dayNotionalVolumeUsd: Math.round(Number(ctx.dayNtlVlm)),
    });
  });

  rows.sort((a, b) => b.dayNotionalVolumeUsd - a.dayNotionalVolumeUsd);
  return rows.slice(0, safeLimit);
}

/** Live Hyperliquid L2 order book for a perpetual coin. */
export async function fetchHyperliquidL2Book(
  rawCoin: string,
  depth = 10,
  testnet = false,
): Promise<HyperliquidL2Book> {
  const coin = normalizeBase(rawCoin);
  if (!coin) {
    throw new Error('Coin is required');
  }
  const safeDepth = clampPositiveInt(depth, 10, 1, 100);
  const book = await getHyperliquidClient(testnet).getOrderBook({ coin });
  if (!book || !book.levels) {
    throw new Error(`No order book returned for ${coin} on Hyperliquid`);
  }
  const [rawBids, rawAsks] = book.levels;
  const bids = rawBids.slice(0, safeDepth).map((l) => ({ price: Number(l.px), size: Number(l.sz) }));
  const asks = rawAsks.slice(0, safeDepth).map((l) => ({ price: Number(l.px), size: Number(l.sz) }));
  const bestBid = bids[0]?.price ?? null;
  const bestAsk = asks[0]?.price ?? null;
  const spreadBps =
    bestBid !== null && bestAsk !== null
      ? Math.round(((bestAsk - bestBid) / ((bestAsk + bestBid) / 2)) * 10_000 * 100) / 100
      : null;
  return { coin, bids, asks, bestBid, bestAsk, spreadBps, timestampMs: book.time };
}

/** Read-only perpetuals clearinghouse state (equity, margin, positions) for any address or vault. */
export async function fetchHyperliquidClearinghouse(
  address: string,
  testnet = false,
): Promise<HyperliquidClearinghouseState> {
  const user = address.trim();
  if (!isValidEvmAddress(user)) {
    throw new Error(`Invalid EVM address: ${address}`);
  }
  const summary = await getHyperliquidClient(testnet).getPerpAccountSummary({ user });
  const positions = summary.assetPositions
    .map(({ position }: { position: PerpPosition }) => {
      const szi = toNum(position.szi);
      return {
        coin: position.coin,
        side: szi >= 0 ? ('LONG' as const) : ('SHORT' as const),
        size: Math.abs(szi),
        entryPx: toNullableNum(position.entryPx),
        positionValue: toNum(position.positionValue),
        unrealizedPnl: toNum(position.unrealizedPnl),
        leverage: `${position.leverage.value}x ${position.leverage.type}`,
        liquidationPx: toNullableNum(position.liquidationPx),
      };
    })
    .filter((p) => p.size > 0)
    .sort((a, b) => b.positionValue - a.positionValue);

  return {
    address: user,
    accountValue: toNum(summary.marginSummary.accountValue),
    totalNotional: toNum(summary.marginSummary.totalNtlPos),
    totalMarginUsed: toNum(summary.marginSummary.totalMarginUsed),
    withdrawable: toNum(summary.withdrawable),
    positions,
  };
}

/** Current Hyperliquid mid prices for every listed coin. */
export async function fetchHyperliquidMids(testnet = false): Promise<AllMidsResponse> {
  return getHyperliquidClient(testnet).getAllMids();
}

export interface AllMidsStream {
  client: HyperliquidWebsocketClient;
  close: () => void;
}

/** Subscribes to the live Hyperliquid allMids WebSocket channel. */
export async function streamHyperliquidAllMids(options: {
  onMids: (mids: Record<string, string>) => void;
  onError?: (error: unknown) => void;
  testnet?: boolean;
}): Promise<AllMidsStream> {
  const client = new HyperliquidWebsocketClient({ testnet: options.testnet ?? false }, silentLogger);
  client.on('message', (event: WebsocketMessageEvent) => {
    if (event.channel !== 'allMids') return;
    options.onMids(event.data.mids);
  });
  client.on('exception', (err: unknown) => options.onError?.(err));
  await client.subscribe({ type: 'allMids' });
  return { client, close: () => client.closeAll() };
}

const silentLogger: DefaultLogger = {
  trace: () => {},
  info: () => {},
  error: (...params: unknown[]) => console.error(...params),
};
