import { Agent, callable, routeAgentRequest } from 'agents';
import {
  canonicalHyperliquidCoins,
  compareTickers,
  fetchHyperliquidClearinghouse,
  fetchHyperliquidFunding,
  fetchHyperliquidL2Book,
  fetchHyperliquidMids,
  isExchangeId,
  hyperliquidHip3Dex,
  isValidEvmAddress,
  normalizeBase,
  resolveHyperliquidCoin,
} from './exchanges.js';
import { formatExchangeError } from './errors.js';
import {
  computeOrderBookImbalance,
  rankFundingExtremes,
  summariseCrossExchangeSpread,
} from './analytics.js';
import {
  applyPriceUpdate,
  createAlert,
  createInitialState,
  evaluateAlerts,
  isAlertDirection,
  MAX_SNAPSHOT_ROWS,
} from './state.js';
import {
  ALL_EXCHANGES,
  type AlertDirection,
  type CompareTickersResult,
  type CrossExchangeSpreadSummary,
  type FundingExtremesSummary,
  type ExchangeId,
  type HyperliquidClearinghouseState,
  type HyperliquidFundingRow,
  type HyperliquidL2Book,
  type MarketAgentState,
  type OrderBookImbalance,
  type PriceAlert,
  type TriggeredAlert,
  type WatchlistPrice,
} from './types.js';

export interface Env {
  CryptoMarketAgent: DurableObjectNamespace<CryptoMarketAgent>;
}

interface AlertRow {
  id: string;
  coin: string;
  direction: string;
  target_price: number;
  created_at: string;
}

export interface SnapshotRow {
  coin: string;
  mid_price: number | null;
  mark_price: number | null;
  funding_rate_1h: number | null;
  captured_at: string;
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

function json(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: { 'cache-control': 'no-store' } });
}

function errorMessage(err: unknown): string {
  return formatExchangeError(err);
}

function parsePositiveIntParam(
  raw: string | null,
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  if (raw === null || raw.trim() === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new HttpError(400, `${name} must be an integer between ${min} and ${max}`);
  }
  return parsed;
}

function parseNonNegativeNumberParam(
  raw: string | null,
  name: string,
  fallback: number,
  max: number,
): number {
  if (raw === null || raw.trim() === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > max) {
    throw new HttpError(400, `${name} must be a number between 0 and ${max}`);
  }
  return parsed;
}

function parseExchangesParam(raw: string | null): ExchangeId[] | undefined {
  if (raw === null || raw.trim() === '') return undefined;
  const values = raw
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter((item) => item.length > 0);
  if (values.length === 0) return undefined;
  const parsed: ExchangeId[] = [];
  for (const item of values) {
    if (!isExchangeId(item)) {
      throw new HttpError(
        400,
        `Unknown exchange "${item}". Supported: ${ALL_EXCHANGES.join(', ')}`,
      );
    }
    parsed.push(item);
  }
  return Array.from(new Set(parsed));
}

async function readJsonBody<T>(request: Request): Promise<T> {
  try {
    return (await request.json()) as T;
  } catch {
    throw new HttpError(400, 'Request body must be valid JSON');
  }
}

/**
 * Stateful market data agent. Each named instance is a Durable Object with its
 * own SQLite database for watchlists, alerts and funding/price snapshots.
 */
export class CryptoMarketAgent extends Agent<Env, MarketAgentState> {
  initialState: MarketAgentState = createInitialState();

  async onStart(): Promise<void> {
    this.sql`CREATE TABLE IF NOT EXISTS watchlist (coin TEXT PRIMARY KEY, added_at TEXT NOT NULL)`;
    this.sql`CREATE TABLE IF NOT EXISTS alerts (
      id TEXT PRIMARY KEY, coin TEXT NOT NULL, direction TEXT NOT NULL,
      target_price REAL NOT NULL, created_at TEXT NOT NULL)`;
    this.sql`CREATE TABLE IF NOT EXISTS snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT, coin TEXT NOT NULL, mid_price REAL,
      mark_price REAL, funding_rate_1h REAL, captured_at TEXT NOT NULL)`;
    this.sql`CREATE INDEX IF NOT EXISTS snapshots_coin_time ON snapshots (coin, captured_at)`;

    const stored = this.sql<{ coin: string }>`SELECT coin FROM watchlist ORDER BY added_at`;
    if (stored.length === 0) {
      const now = new Date().toISOString();
      for (const coin of this.state.watchlist) {
        this.sql`INSERT OR IGNORE INTO watchlist (coin, added_at) VALUES (${coin}, ${now})`;
      }
    }
  }

  // Market data

  @callable({ description: 'Best bid/ask snapshot for a coin across all 10 exchanges' })
  async getPrices(symbol = 'BTC', exchanges?: ExchangeId[]): Promise<CompareTickersResult> {
    return compareTickers(symbol, exchanges);
  }

  @callable({ description: 'Hyperliquid perpetual funding rates with mark and oracle prices' })
  async getHyperliquidFunding(coins?: string[], limit = 10): Promise<HyperliquidFundingRow[]> {
    return fetchHyperliquidFunding(coins, limit);
  }

  @callable({ description: 'Hyperliquid L2 order book depth' })
  async getOrderbook(coin = 'ETH', depth = 10): Promise<HyperliquidL2Book> {
    return fetchHyperliquidL2Book(coin, depth);
  }

  @callable({ description: 'Read-only Hyperliquid clearinghouse state for a wallet or vault' })
  async getPositions(address: string): Promise<HyperliquidClearinghouseState> {
    return fetchHyperliquidClearinghouse(address);
  }

  @callable({ description: 'Recent persisted price and funding snapshots for a coin' })
  async getSnapshots(coin: string, limit = 100): Promise<SnapshotRow[]> {
    if (!coin.trim()) throw new Error('Coin is required');
    const base = await resolveHyperliquidCoin(coin);
    const safeLimit = Number.isFinite(limit) ? Math.min(1000, Math.max(1, Math.trunc(limit))) : 100;
    return this.sql<SnapshotRow>`SELECT coin, mid_price, mark_price, funding_rate_1h, captured_at
      FROM snapshots WHERE coin = ${base} ORDER BY id DESC LIMIT ${safeLimit}`;
  }

  // Watchlist

  @callable({ description: 'Replace the watchlist used by scheduled polling' })
  async setWatchlist(coins: string[]): Promise<string[]> {
    const trimmed = coins.map((c) => c.trim()).filter((c) => c.length > 0);
    const watchlist = Array.from(new Set(await canonicalHyperliquidCoins(trimmed)));
    if (watchlist.length === 0) {
      throw new Error('Watchlist must contain at least one valid coin');
    }
    const now = new Date().toISOString();
    this.sql`DELETE FROM watchlist`;
    for (const coin of watchlist) {
      this.sql`INSERT INTO watchlist (coin, added_at) VALUES (${coin}, ${now})`;
    }
    this.setState({ ...this.state, watchlist });
    return watchlist;
  }

  @callable({ description: 'Current watchlist' })
  getWatchlist(): string[] {
    return this.sql<{ coin: string }>`SELECT coin FROM watchlist ORDER BY added_at`.map((r) => r.coin);
  }

  // Alerts

  @callable({ description: 'Add a one-shot price alert evaluated against Hyperliquid mids' })
  async addAlert(coin: string, direction: AlertDirection, targetPrice: number): Promise<PriceAlert> {
    if (!isAlertDirection(direction)) throw new Error('direction must be "above" or "below"');
    const canonical = await resolveHyperliquidCoin(coin);
    const alert = { ...createAlert(coin, direction, targetPrice), coin: canonical };
    this.sql`INSERT INTO alerts (id, coin, direction, target_price, created_at)
      VALUES (${alert.id}, ${alert.coin}, ${alert.direction}, ${alert.targetPrice}, ${alert.createdAt})`;
    return alert;
  }

  @callable({ description: 'List active price alerts' })
  listAlerts(): PriceAlert[] {
    return this.sql<AlertRow>`SELECT id, coin, direction, target_price, created_at FROM alerts ORDER BY created_at`
      .filter((r) => isAlertDirection(r.direction))
      .map((r) => ({
        id: r.id,
        coin: r.coin,
        direction: r.direction === 'above' ? 'above' : 'below',
        targetPrice: r.target_price,
        createdAt: r.created_at,
      }));
  }

  @callable({ description: 'Remove a price alert by id' })
  removeAlert(id: string): boolean {
    const existing = this.sql<{ id: string }>`SELECT id FROM alerts WHERE id = ${id}`;
    if (existing.length === 0) return false;
    this.sql`DELETE FROM alerts WHERE id = ${id}`;
    return true;
  }

  @callable({ description: 'Compare best bid/ask, tightest spread, and cross-venue mid dispersion across exchanges' })
  async getSpreadSummary(
    symbol = 'BTC',
    exchanges?: ExchangeId[],
  ): Promise<CrossExchangeSpreadSummary> {
    const compared = await compareTickers(symbol, exchanges);
    return summariseCrossExchangeSpread(compared);
  }

  @callable({ description: 'Rank top positive and negative Hyperliquid perpetual funding extremes by 24h volume' })
  async getFundingExtremes(
    minDayVolumeUsd = 1_000_000,
    limit = 5,
  ): Promise<FundingExtremesSummary> {
    const rows = await fetchHyperliquidFunding(undefined, 200);
    return rankFundingExtremes(rows, { minDayVolumeUsd, limit });
  }

  @callable({ description: 'Compute top-N bid/ask notional imbalance and weighted mid price for a Hyperliquid L2 book' })
  async getOrderbookImbalance(coin = 'ETH', depth = 10): Promise<OrderBookImbalance> {
    const book = await fetchHyperliquidL2Book(coin, depth);
    return computeOrderBookImbalance(book, depth);
  }

  @callable({ description: 'Run an immediate watchlist poll, evaluate alerts, persist snapshots, and return state' })
  async triggerPoll(): Promise<MarketAgentState> {
    await this.pollMarkets();
    return this.state;
  }

  @callable({ description: 'Clear the lastError field from agent state' })
  clearLastError(): MarketAgentState {
    if (this.state.lastError !== null) {
      this.setState({ ...this.state, lastError: null });
    }
    return this.state;
  }

  // Scheduled polling

  @callable({ description: 'Start recurring watchlist polling (seconds, minimum 10)' })
  async startPolling(intervalSeconds = 60): Promise<{ scheduleId: string; intervalSeconds: number }> {
    if (!Number.isFinite(intervalSeconds) || intervalSeconds <= 0) {
      throw new Error('intervalSeconds must be a positive number');
    }
    await this.stopPolling();
    const seconds = Math.max(10, Math.round(intervalSeconds));
    const schedule = await this.scheduleEvery(seconds, 'pollMarkets');
    this.setState({ ...this.state, pollingIntervalSeconds: seconds });
    await this.pollMarkets();
    return { scheduleId: schedule.id, intervalSeconds: seconds };
  }

  @callable({ description: 'Stop recurring polling' })
  async stopPolling(): Promise<number> {
    const schedules = this.getSchedules().filter((s) => s.callback === 'pollMarkets');
    for (const s of schedules) await this.cancelSchedule(s.id);
    if (this.state.pollingIntervalSeconds !== null) {
      this.setState({ ...this.state, pollingIntervalSeconds: null });
    }
    return schedules.length;
  }

  /** Scheduled callback: refresh prices and funding, fire alerts, persist snapshots, broadcast state. */
  async pollMarkets(): Promise<void> {
    // Stored coins are canonicalised on read, so watchlists saved before canonical
    // names were introduced (for example KPEPE) still match the allMids keys.
    const storedAlerts = this.listAlerts();
    const [watchlist, alertCoins] = await Promise.all([
      canonicalHyperliquidCoins(this.getWatchlist()),
      canonicalHyperliquidCoins(storedAlerts.map((a) => a.coin)),
    ]);
    const alerts = storedAlerts.map((a, i) => ({ ...a, coin: alertCoins[i] ?? a.coin }));
    const hip3Dexes = [...watchlist, ...alertCoins]
      .map(hyperliquidHip3Dex)
      .filter((d): d is string => d !== null);
    try {
      const [mids, funding] = await Promise.all([
        fetchHyperliquidMids(false, hip3Dexes),
        fetchHyperliquidFunding(watchlist, watchlist.length || 10),
      ]);
      const fundingByCoin = new Map(funding.map((f) => [f.coin, f]));
      const now = new Date();
      const capturedAt = now.toISOString();

      const prices: WatchlistPrice[] = watchlist.map((coin) => {
        const mid = mids[coin];
        const f = fundingByCoin.get(coin);
        return {
          coin,
          midPrice: mid === undefined ? null : Number(mid),
          fundingRate1h: f?.fundingRate1h ?? null,
          markPrice: f?.markPrice ?? null,
        };
      });

      for (const p of prices) {
        this.sql`INSERT INTO snapshots (coin, mid_price, mark_price, funding_rate_1h, captured_at)
          VALUES (${p.coin}, ${p.midPrice}, ${p.markPrice}, ${p.fundingRate1h}, ${capturedAt})`;
      }
      this.sql`DELETE FROM snapshots WHERE id <= (SELECT MAX(id) FROM snapshots) - ${MAX_SNAPSHOT_ROWS}`;

      const triggered: TriggeredAlert[] = evaluateAlerts(alerts, mids, now);
      for (const t of triggered) this.sql`DELETE FROM alerts WHERE id = ${t.id}`;

      this.setState(applyPriceUpdate({ ...this.state, watchlist }, prices, triggered, now));
    } catch (err) {
      this.setState({ ...this.state, lastError: errorMessage(err) });
    }
  }

  // HTTP

  async onRequest(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '');
    const segment = path.slice(path.lastIndexOf('/') + 1);
    const q = url.searchParams;

    try {
      switch (segment) {
        case 'health':
          return json({ ok: true, state: this.state });
        case 'prices': {
          const symbol = q.get('symbol') ?? 'BTC';
          if (!normalizeBase(symbol)) {
            throw new HttpError(400, 'symbol must not be empty');
          }
          const exchanges = parseExchangesParam(q.get('exchanges'));
          return json(await this.getPrices(symbol, exchanges));
        }
        case 'funding': {
          const coins = q.get('coins')?.split(',').map((c) => c.trim()).filter(Boolean);
          const limit = parsePositiveIntParam(q.get('limit'), 'limit', 10, 1, 200);
          return json(await this.getHyperliquidFunding(coins, limit));
        }
        case 'orderbook': {
          const coin = q.get('coin') ?? 'ETH';
          if (!normalizeBase(coin)) {
            throw new HttpError(400, 'coin must not be empty');
          }
          const depth = parsePositiveIntParam(q.get('depth'), 'depth', 10, 1, 100);
          return json(await this.getOrderbook(coin, depth));
        }
        case 'spread': {
          const symbol = q.get('symbol') ?? 'BTC';
          if (!normalizeBase(symbol)) {
            throw new HttpError(400, 'symbol must not be empty');
          }
          const exchanges = parseExchangesParam(q.get('exchanges'));
          return json(await this.getSpreadSummary(symbol, exchanges));
        }
        case 'funding-extremes': {
          const minVolume = parseNonNegativeNumberParam(
            q.get('minVolume'),
            'minVolume',
            1_000_000,
            100_000_000_000,
          );
          const limit = parsePositiveIntParam(q.get('limit'), 'limit', 5, 1, 50);
          return json(await this.getFundingExtremes(minVolume, limit));
        }
        case 'orderbook-imbalance': {
          const coin = q.get('coin') ?? 'ETH';
          if (!normalizeBase(coin)) {
            throw new HttpError(400, 'coin must not be empty');
          }
          const depth = parsePositiveIntParam(q.get('depth'), 'depth', 10, 1, 100);
          return json(await this.getOrderbookImbalance(coin, depth));
        }
        case 'poll': {
          if (request.method !== 'POST') {
            throw new HttpError(405, 'Use POST /poll to trigger an immediate watchlist poll');
          }
          return json(await this.triggerPoll());
        }
        case 'positions': {
          const address = q.get('address');
          if (!address) throw new HttpError(400, 'address is required');
          if (!isValidEvmAddress(address)) {
            throw new HttpError(400, `Invalid EVM address: ${address}`);
          }
          return json(await this.getPositions(address));
        }
        case 'watchlist': {
          if (request.method === 'PUT' || request.method === 'POST') {
            const body = await readJsonBody<{ coins?: unknown }>(request);
            if (!Array.isArray(body.coins) || !body.coins.every((c) => typeof c === 'string')) {
              throw new HttpError(400, 'coins must be an array of coin symbols');
            }
            try {
              return json({ watchlist: await this.setWatchlist(body.coins) });
            } catch (err) {
              throw new HttpError(400, errorMessage(err));
            }
          }
          return json({ watchlist: this.getWatchlist() });
        }
        case 'alerts': {
          if (request.method === 'POST') {
            const body = await readJsonBody<{
              coin?: unknown;
              direction?: unknown;
              targetPrice?: unknown;
            }>(request);
            if (
              typeof body.coin !== 'string' ||
              typeof body.direction !== 'string' ||
              !isAlertDirection(body.direction)
            ) {
              throw new HttpError(400, 'coin and direction ("above" or "below") are required');
            }
            const targetPrice = Number(body.targetPrice);
            if (!Number.isFinite(targetPrice) || targetPrice <= 0) {
              throw new HttpError(400, 'targetPrice must be a positive number');
            }
            try {
              return json(await this.addAlert(body.coin, body.direction, targetPrice), 201);
            } catch (err) {
              throw new HttpError(400, errorMessage(err));
            }
          }
          if (request.method === 'DELETE') {
            const id = q.get('id');
            if (!id) throw new HttpError(400, 'id is required');
            return json({ removed: this.removeAlert(id) });
          }
          return json(this.listAlerts());
        }
        case 'snapshots': {
          const coin = q.get('coin') ?? 'BTC';
          if (!normalizeBase(coin)) {
            throw new HttpError(400, 'coin must not be empty');
          }
          const limit = parsePositiveIntParam(q.get('limit'), 'limit', 100, 1, 1000);
          return json(await this.getSnapshots(coin, limit));
        }
        case 'polling': {
          if (request.method === 'POST') {
            const interval = parsePositiveIntParam(q.get('interval'), 'interval', 60, 10, 86_400);
            return json(await this.startPolling(interval), 201);
          }
          if (request.method === 'DELETE') return json({ cancelled: await this.stopPolling() });
          return json({
            intervalSeconds: this.state.pollingIntervalSeconds,
            watchlist: this.getWatchlist(),
          });
        }
        default:
          return json(
            {
              error: 'Not found',
              routes: [
                'health',
                'prices',
                'spread',
                'funding',
                'funding-extremes',
                'orderbook',
                'orderbook-imbalance',
                'positions',
                'poll',
                'watchlist',
                'alerts',
                'snapshots',
                'polling',
              ],
            },
            404,
          );
      }
    } catch (err) {
      if (err instanceof HttpError) {
        return json({ error: err.message }, err.status);
      }
      return json({ error: errorMessage(err) }, 502);
    }
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const routed = await routeAgentRequest(request, env);
    return (
      routed ??
      Response.json(
        { error: 'Not found. Use /agents/crypto-market-agent/<name>/<route>' },
        { status: 404 },
      )
    );
  },
} satisfies ExportedHandler<Env>;
