import { Agent, callable, routeAgentRequest } from 'agents';
import {
  compareTickers,
  fetchHyperliquidClearinghouse,
  fetchHyperliquidFunding,
  fetchHyperliquidL2Book,
  fetchHyperliquidMids,
  normalizeBase,
} from './exchanges.js';
import {
  applyPriceUpdate,
  createAlert,
  createInitialState,
  evaluateAlerts,
  isAlertDirection,
  MAX_SNAPSHOT_ROWS,
  normaliseWatchlist,
} from './state.js';
import type {
  AlertDirection,
  CompareTickersResult,
  HyperliquidClearinghouseState,
  HyperliquidFundingRow,
  HyperliquidL2Book,
  MarketAgentState,
  PriceAlert,
  TriggeredAlert,
  WatchlistPrice,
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

function json(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: { 'cache-control': 'no-store' } });
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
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
  async getPrices(symbol = 'BTC'): Promise<CompareTickersResult> {
    return compareTickers(symbol);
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
  getSnapshots(coin: string, limit = 100): SnapshotRow[] {
    const base = normalizeBase(coin);
    return this.sql<SnapshotRow>`SELECT coin, mid_price, mark_price, funding_rate_1h, captured_at
      FROM snapshots WHERE coin = ${base} ORDER BY id DESC LIMIT ${Math.min(limit, 1000)}`;
  }

  // Watchlist

  @callable({ description: 'Replace the watchlist used by scheduled polling' })
  setWatchlist(coins: string[]): string[] {
    const watchlist = normaliseWatchlist(coins);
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
  addAlert(coin: string, direction: AlertDirection, targetPrice: number): PriceAlert {
    if (!isAlertDirection(direction)) throw new Error('direction must be "above" or "below"');
    const alert = createAlert(coin, direction, targetPrice);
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

  // Scheduled polling

  @callable({ description: 'Start recurring watchlist polling (seconds, minimum 10)' })
  async startPolling(intervalSeconds = 60): Promise<{ scheduleId: string; intervalSeconds: number }> {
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
    const watchlist = this.getWatchlist();
    try {
      const [mids, funding] = await Promise.all([
        fetchHyperliquidMids(),
        fetchHyperliquidFunding(watchlist, watchlist.length || 10),
      ]);
      const fundingByCoin = new Map(funding.map((f) => [f.coin.toUpperCase(), f]));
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

      const triggered: TriggeredAlert[] = evaluateAlerts(this.listAlerts(), mids, now);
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
        case 'prices':
          return json(await this.getPrices(q.get('symbol') ?? 'BTC'));
        case 'funding': {
          const coins = q.get('coins')?.split(',').filter(Boolean);
          return json(await this.getHyperliquidFunding(coins, Number(q.get('limit') ?? 10)));
        }
        case 'orderbook':
          return json(await this.getOrderbook(q.get('coin') ?? 'ETH', Number(q.get('depth') ?? 10)));
        case 'positions': {
          const address = q.get('address');
          if (!address) return json({ error: 'address is required' }, 400);
          return json(await this.getPositions(address));
        }
        case 'alerts': {
          if (request.method === 'POST') {
            const body: { coin?: string; direction?: string; targetPrice?: number } = await request.json();
            if (!body.coin || !body.direction || !isAlertDirection(body.direction)) {
              return json({ error: 'coin and direction ("above" or "below") are required' }, 400);
            }
            return json(this.addAlert(body.coin, body.direction, Number(body.targetPrice)), 201);
          }
          if (request.method === 'DELETE') {
            const id = q.get('id');
            if (!id) return json({ error: 'id is required' }, 400);
            return json({ removed: this.removeAlert(id) });
          }
          return json(this.listAlerts());
        }
        case 'snapshots':
          return json(this.getSnapshots(q.get('coin') ?? 'BTC', Number(q.get('limit') ?? 100)));
        case 'polling': {
          if (request.method === 'POST') {
            return json(await this.startPolling(Number(q.get('interval') ?? 60)), 201);
          }
          if (request.method === 'DELETE') return json({ cancelled: await this.stopPolling() });
          return json({ intervalSeconds: this.state.pollingIntervalSeconds, watchlist: this.getWatchlist() });
        }
        default:
          return json(
            {
              error: 'Not found',
              routes: ['health', 'prices', 'funding', 'orderbook', 'positions', 'alerts', 'snapshots', 'polling'],
            },
            404,
          );
      }
    } catch (err) {
      return json({ error: errorMessage(err) }, 502);
    }
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const routed = await routeAgentRequest(request, env);
    return routed ?? Response.json({ error: 'Not found. Use /agents/crypto-market-agent/<name>/<route>' }, { status: 404 });
  },
} satisfies ExportedHandler<Env>;
