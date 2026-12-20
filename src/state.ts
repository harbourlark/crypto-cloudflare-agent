import type {
  AlertDirection,
  MarketAgentState,
  PriceAlert,
  TriggeredAlert,
  WatchlistPrice,
} from './types.js';
import { normalizeBase } from './exchanges.js';

export const DEFAULT_WATCHLIST: readonly string[] = ['BTC', 'ETH', 'SOL', 'HYPE'];
export const MAX_SNAPSHOT_ROWS = 5_000;

export function createInitialState(): MarketAgentState {
  return {
    watchlist: [...DEFAULT_WATCHLIST],
    prices: [],
    lastTriggered: [],
    pollingIntervalSeconds: null,
    lastUpdatedAt: null,
    lastError: null,
  };
}

export function isAlertDirection(value: string): value is AlertDirection {
  return value === 'above' || value === 'below';
}

export function createAlert(
  rawCoin: string,
  direction: AlertDirection,
  targetPrice: number,
  now = new Date(),
): PriceAlert {
  if (!Number.isFinite(targetPrice) || targetPrice <= 0) {
    throw new Error('Target price must be a positive number');
  }
  const coin = normalizeBase(rawCoin);
  if (!coin) throw new Error('Coin is required');
  return {
    id: crypto.randomUUID(),
    coin,
    direction,
    targetPrice,
    createdAt: now.toISOString(),
  };
}

export function isAlertHit(alert: PriceAlert, price: number): boolean {
  return alert.direction === 'above' ? price >= alert.targetPrice : price <= alert.targetPrice;
}

/** Returns alerts crossed by the given mid prices. Alerts are one-shot, so callers remove them after. */
export function evaluateAlerts(
  alerts: readonly PriceAlert[],
  mids: Readonly<Record<string, string | number>>,
  now = new Date(),
): TriggeredAlert[] {
  const triggered: TriggeredAlert[] = [];
  for (const alert of alerts) {
    const raw = mids[alert.coin];
    if (raw === undefined) continue;
    const price = Number(raw);
    if (!Number.isFinite(price) || !isAlertHit(alert, price)) continue;
    triggered.push({ ...alert, observedPrice: price, triggeredAt: now.toISOString() });
  }
  return triggered;
}

export function normaliseWatchlist(coins: readonly string[]): string[] {
  return Array.from(new Set(coins.map((c) => normalizeBase(c)).filter((c) => c.length > 0)));
}

export function applyPriceUpdate(
  state: MarketAgentState,
  prices: WatchlistPrice[],
  triggered: TriggeredAlert[],
  now = new Date(),
): MarketAgentState {
  return {
    ...state,
    prices,
    lastTriggered: [...triggered, ...state.lastTriggered].slice(0, 20),
    lastUpdatedAt: now.toISOString(),
    lastError: null,
  };
}
