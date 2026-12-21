export type ExchangeId =
  | 'hyperliquid'
  | 'binance'
  | 'bybit'
  | 'okx'
  | 'bitget'
  | 'kucoin'
  | 'gateio'
  | 'coinbase'
  | 'kraken'
  | 'htx';

export const ALL_EXCHANGES: readonly ExchangeId[] = [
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
];

export interface ExchangeDescriptor {
  id: ExchangeId;
  name: string;
  sdk: string;
  marketFormat: string;
}

export interface BookLevel {
  price: number;
  size: number;
}

export interface NormalizedOrderBook {
  exchange: ExchangeId;
  market: string;
  symbol: string;
  bids: BookLevel[];
  asks: BookLevel[];
  latencyMs: number;
  timestampMs: number;
}

export interface ExchangeTicker {
  exchange: ExchangeId;
  market: string;
  symbol: string;
  bestBid: number;
  bestAsk: number;
  midPrice: number;
  spreadBps: number;
  latencyMs: number;
}

export interface CompareTickersResult {
  symbol: string;
  tickers: ExchangeTicker[];
  errors: Array<{ exchange: ExchangeId; message: string }>;
}

export interface HyperliquidFundingRow {
  coin: string;
  markPrice: number;
  oraclePrice: number;
  midPrice: number | null;
  fundingRate1h: number;
  fundingRateAnnualisedPct: number;
  openInterest: number;
  dayNotionalVolumeUsd: number;
}
export interface HyperliquidL2Book {
  coin: string;
  bids: BookLevel[];
  asks: BookLevel[];
  bestBid: number | null;
  bestAsk: number | null;
  spreadBps: number | null;
  timestampMs: number;
}

export interface HyperliquidClearinghouseState {
  address: string;
  accountValue: number;
  totalNotional: number;
  totalMarginUsed: number;
  withdrawable: number;
  positions: Array<{
    coin: string;
    side: 'LONG' | 'SHORT';
    size: number;
    entryPx: number | null;
    positionValue: number;
    unrealizedPnl: number;
    leverage: string;
    liquidationPx: number | null;
  }>;
}

export type AlertDirection = 'above' | 'below';

export interface PriceAlert {
  id: string;
  coin: string;
  direction: AlertDirection;
  targetPrice: number;
  createdAt: string;
}

export interface TriggeredAlert extends PriceAlert {
  observedPrice: number;
  triggeredAt: string;
}

export interface WatchlistPrice {
  coin: string;
  midPrice: number | null;
  fundingRate1h: number | null;
  markPrice: number | null;
}

export interface MarketAgentState {
  watchlist: string[];
  prices: WatchlistPrice[];
  lastTriggered: TriggeredAlert[];
  pollingIntervalSeconds: number | null;
  lastUpdatedAt: string | null;
  lastError: string | null;
}

export interface CrossExchangeSpreadSummary {
  symbol: string;
  venueCount: number;
  bestBidVenue: ExchangeTicker | null;
  bestAskVenue: ExchangeTicker | null;
  tightestSpreadVenue: ExchangeTicker | null;
  widestSpreadVenue: ExchangeTicker | null;
  crossVenueDispersionBps: number | null;
  errors: Array<{ exchange: ExchangeId; message: string }>;
}

export interface FundingExtremesSummary {
  minDayVolumeUsd: number;
  qualifiedCount: number;
  averageAnnualisedPct: number | null;
  topPositive: HyperliquidFundingRow[];
  topNegative: HyperliquidFundingRow[];
}

export interface OrderBookImbalance {
  coin: string;
  levelsUsed: number;
  bidNotionalUsd: number;
  askNotionalUsd: number;
  imbalanceRatio: number;
  weightedMidPrice: number | null;
}
