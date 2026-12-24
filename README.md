# crypto-cloudflare-agent

[![CI](https://github.com/harbourlark/crypto-cloudflare-agent/actions/workflows/ci.yml/badge.svg)](https://github.com/harbourlark/crypto-cloudflare-agent/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/crypto-cloudflare-agent.svg)](https://www.npmjs.com/package/crypto-cloudflare-agent)
[![Node](https://img.shields.io/badge/node-%3E%3D20-339933)](https://nodejs.org/)
[![Cloudflare Workers](https://img.shields.io/badge/Cloudflare-Workers%20%2B%20Agents%20SDK-F38020)](https://developers.cloudflare.com/agents/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178C6)](https://www.typescriptlang.org/)
[![Licence: MIT](https://img.shields.io/badge/licence-MIT-blue.svg)](./LICENSE)

A stateful crypto market data agent for Cloudflare Workers, built on the [Cloudflare Agents SDK](https://developers.cloudflare.com/agents/) and the [Siebly](https://siebly.io) TypeScript SDKs. Each named agent instance runs inside a Durable Object with its own embedded SQLite database for watchlists, one-shot price alerts, scheduled polling, and historical price/funding snapshots across all 10 active exchanges, with Hyperliquid as the primary real-time perpetuals venue.

## Architecture

```text
  HTTP / WebSocket RPC client (AgentClient, curl, browser, AI agent)
                                |
                                v
                 Cloudflare Worker (src/agent.ts)
                  routeAgentRequest(request, env)
                                |
                                v
         Durable Object: CryptoMarketAgent (per named instance)
          +--------------------------------------------------+
          |  SQLite tables: watchlist | alerts | snapshots   |
          |  State broadcast: this.setState(...)             |
          |  Scheduler: scheduleEvery(seconds, 'pollMarkets')|
          +--------------------------------------------------+
                                |
            Shared Siebly REST clients (cache: 'no-store')
                                |
   +----------------------------+----------------------------+
   |                                                         |
   v                                                         v
Hyperliquid (@siebly/hyperliquid-api)       9 Spot Exchanges (Siebly SDKs)
- allMids, perp funding, L2 book            - Binance, Bybit, OKX, Bitget,
- clearinghouse/vault state, WS stream        KuCoin, Gate.io, Coinbase,
                                              Kraken, HTX
```

## Quick start

Install from npm:

```bash
npm install crypto-cloudflare-agent
```

```bash
git clone https://github.com/harbourlark/crypto-cloudflare-agent.git
cd crypto-cloudflare-agent
npm install
```

### 1. Run the unit tests and live mainnet smoke test (Node, zero API keys)

```bash
npm test
npm run smoke
```

`npm test` runs the deterministic `node:test` suite across state transitions, alert evaluation, cross-exchange spread summaries, Hyperliquid funding-extreme ranking, and L2 order book imbalance. `npm run smoke` runs 9 live mainnet checks against all 10 exchanges, Hyperliquid funding, L2 depth, the HLP vault clearinghouse state, the live `allMids` WebSocket stream, exchange subset deduplication, input validation guards, and analytics helpers.

### 2. Run locally with Wrangler

```bash
npm run dev
```

Wrangler serves the Durable Object locally on `http://localhost:8787`. Test routes directly against any named instance (for example `desk-1`):

```bash
curl "http://localhost:8787/agents/crypto-market-agent/desk-1/health"
curl "http://localhost:8787/agents/crypto-market-agent/desk-1/prices?symbol=BTC"
curl "http://localhost:8787/agents/crypto-market-agent/desk-1/prices?symbol=ETH&exchanges=hyperliquid,binance,okx"
curl "http://localhost:8787/agents/crypto-market-agent/desk-1/funding?coins=BTC,ETH,SOL,HYPE&limit=4"
curl "http://localhost:8787/agents/crypto-market-agent/desk-1/orderbook?coin=ETH&depth=10"
curl "http://localhost:8787/agents/crypto-market-agent/desk-1/positions?address=0xdfc24b077bc1425ad1dea75bcb6f8158e10df303"
```

### 3. Deploy to Cloudflare Workers

```bash
npm run deploy
```

## HTTP API reference

All routes are mounted under `/agents/crypto-market-agent/<instance-name>/`. Invalid query parameters or JSON payloads return `400 Bad Request`; upstream exchange failures return `502 Bad Gateway`.

| Method | Route | Query / JSON body | Description |
| --- | --- | --- | --- |
| `GET` | `/health` | none | Current agent state, watchlist, polling status, and last update |
| `GET` | `/prices` | `?symbol=BTC&exchanges=hyperliquid,binance` | Best bid/ask, mid price, spread (bps), and latency across exchanges |
| `GET` | `/spread` | `?symbol=BTC&exchanges=hyperliquid,binance` | Best bid/ask venue, tightest/widest spread, and cross-venue mid dispersion (bps) |
| `GET` | `/funding` | `?coins=BTC,ETH,SOL&limit=10` | Hyperliquid perpetual funding rates, mark/oracle prices, OI, 24h volume |
| `GET` | `/funding-extremes` | `?minVolume=1000000&limit=5` | Volume-filtered top positive and negative Hyperliquid funding rates |
| `GET` | `/orderbook` | `?coin=ETH&depth=10` | Hyperliquid L2 order book depth (1 to 100 levels) |
| `GET` | `/orderbook-imbalance` | `?coin=ETH&depth=10` | Top-N bid/ask notional volume imbalance `[-1, 1]` and weighted mid price |
| `GET` | `/positions` | `?address=0x...` | Read-only Hyperliquid clearinghouse equity, margin, and open positions |
| `GET` | `/watchlist` | none | Current watchlist stored in SQLite |
| `PUT` | `/watchlist` | `{ "coins": ["BTC", "ETH", "SOL"] }` | Replace the watchlist used by scheduled polling |
| `GET` | `/alerts` | none | List active one-shot price alerts |
| `POST` | `/alerts` | `{ "coin": "BTC", "direction": "above", "targetPrice": 120000 }` | Create a one-shot price alert evaluated against Hyperliquid mids |
| `DELETE` | `/alerts` | `?id=<alert-id>` | Remove an active price alert |
| `GET` | `/snapshots` | `?coin=BTC&limit=100` | Recent persisted price and funding snapshots (up to 1000 rows) |
| `GET` | `/polling` | none | Current polling interval and watchlist |
| `POST` | `/polling` | `?interval=60` | Start recurring polling (10 to 86400 seconds) |
| `DELETE` | `/polling` | none | Stop recurring polling |
| `POST` | `/poll` | none | Trigger an immediate watchlist poll, alert evaluation, and snapshot write |

See [`examples/client.ts`](./examples/client.ts) for a complete runnable script exercising prices, funding, watchlist updates, polling, and alerts.

## WebSocket RPC (`@callable` methods)

Every method on `CryptoMarketAgent` decorated with `@callable()` can be invoked directly over WebSockets from `AgentClient` or `useAgent` in the Cloudflare Agents SDK:

- `getPrices(symbol?, exchanges?)`
- `getSpreadSummary(symbol?, exchanges?)`
- `getHyperliquidFunding(coins?, limit?)`
- `getFundingExtremes(minDayVolumeUsd?, limit?)`
- `getOrderbook(coin?, depth?)`
- `getOrderbookImbalance(coin?, depth?)`
- `getPositions(address)`
- `getSnapshots(coin, limit?)`
- `setWatchlist(coins)` / `getWatchlist()`
- `addAlert(coin, direction, targetPrice)` / `listAlerts()` / `removeAlert(id)`
- `startPolling(intervalSeconds?)` / `stopPolling()` / `triggerPoll()` / `clearLastError()`

State changes from `pollMarkets()` are broadcast automatically to every connected WebSocket client via `this.setState(...)`.

## Supported exchanges and Siebly SDKs

All 10 active [Siebly](https://siebly.com) exchange SDKs are wired in with zero hardcoded exchange URLs. Documentation lives at [docs.siebly.com](https://docs.siebly.com/) and [docs.siebly.com/hyperliquid/](https://docs.siebly.com/hyperliquid/).

| Exchange | Market format | npm package | GitHub repository | Docs |
| --- | --- | --- | --- | --- |
| Hyperliquid | `BTC-PERP` | [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) | [sieblyio/hyperliquid-api](https://github.com/sieblyio/hyperliquid-api) | [Hyperliquid docs](https://docs.siebly.com/hyperliquid/) |
| Binance | `BTCUSDT` | [`binance`](https://www.npmjs.com/package/binance) | [sieblyio/binance](https://github.com/sieblyio/binance) | [docs.siebly.com/binance/](https://docs.siebly.com/binance/) |
| Bybit | `BTCUSDT` | [`bybit-api`](https://www.npmjs.com/package/bybit-api) | [sieblyio/bybit-api](https://github.com/sieblyio/bybit-api) | [docs.siebly.com/bybit/](https://docs.siebly.com/bybit/) |
| OKX | `BTC-USDT` | [`okx-api`](https://www.npmjs.com/package/okx-api) | [sieblyio/okx-api](https://github.com/sieblyio/okx-api) | [docs.siebly.com/okx/](https://docs.siebly.com/okx/) |
| Bitget | `BTCUSDT` | [`bitget-api`](https://www.npmjs.com/package/bitget-api) | [sieblyio/bitget-api](https://github.com/sieblyio/bitget-api) | [docs.siebly.com/bitget/](https://docs.siebly.com/bitget/) |
| KuCoin | `BTC-USDT` | [`kucoin-api`](https://www.npmjs.com/package/kucoin-api) | [sieblyio/kucoin-api](https://github.com/sieblyio/kucoin-api) | [docs.siebly.com/kucoin/](https://docs.siebly.com/kucoin/) |
| Gate.io | `BTC_USDT` | [`gateio-api`](https://www.npmjs.com/package/gateio-api) | [sieblyio/gateio-api](https://github.com/sieblyio/gateio-api) | [docs.siebly.com/gateio/](https://docs.siebly.com/gateio/) |
| Coinbase | `BTC-USD` | [`coinbase-api`](https://www.npmjs.com/package/coinbase-api) | [sieblyio/coinbase-api](https://github.com/sieblyio/coinbase-api) | [docs.siebly.com/coinbase/](https://docs.siebly.com/coinbase/) |
| Kraken | `XBTUSD` | [`@siebly/kraken-api`](https://www.npmjs.com/package/@siebly/kraken-api) | [sieblyio/kraken-api](https://github.com/sieblyio/kraken-api) | [docs.siebly.com/kraken/](https://docs.siebly.com/kraken/) |
| HTX | `btcusdt` | [`@siebly/htx-api`](https://www.npmjs.com/package/@siebly/htx-api) | [sieblyio/htx-api](https://github.com/sieblyio/htx-api) | [docs.siebly.com/htx/](https://docs.siebly.com/htx/) |

## Security and extending to trading

Out of the box, every route in this agent uses public market data and read-only clearinghouse endpoints, so no API keys or private keys are needed.

If you extend the agent with authenticated order placement or account endpoints:

- Store credentials exclusively in Wrangler secrets (`npx wrangler secret put`), never in `wrangler.jsonc` or source files.
- For Hyperliquid, use a dedicated API (agent) wallet rather than your main wallet private key.
- For exchange API keys, always configure strict IP whitelists where supported and grant only the minimum permissions required for the agent's capabilities (for example, disable withdrawal permissions).
- Protect your Worker routes with authentication (such as Cloudflare Access or bearer token checks in `fetch`) before exposing any authenticated actions.

## Troubleshooting

- **`workerd` cache mode errors**: Cloudflare Workers only accepts `cache: 'no-store'` on `fetch`. Every Siebly client in `src/exchanges.ts` passes `{ fetchOptions: { cache: 'no-store' } }` so the exact same code runs in both Node and Workers.
- **`nodejs_compat` flag**: Keep `"compatibility_flags": ["nodejs_compat"]` enabled in `wrangler.jsonc` so Node built-ins used by dependencies resolve cleanly inside Workers.
- **SQLite migration on first deploy**: `wrangler.jsonc` includes `"new_sqlite_classes": ["CryptoMarketAgent"]` under `migrations`. Keep that tag intact when deploying to a new Cloudflare account.

## Related projects

- [hyperliquid-api-mcp](https://github.com/harbourlark/hyperliquid-api-mcp): Hyperliquid MCP server for Claude, Cursor, and Windsurf
- [crypto-exchange-mcp-server](https://github.com/harbourlark/crypto-exchange-mcp-server): Multi-exchange MCP server across all 10 Siebly SDKs
- [crypto-ai-sdk-tools](https://github.com/harbourlark/crypto-ai-sdk-tools): Typed Vercel AI SDK tools for crypto market data across 10 exchanges
- [hyperliquid-cli](https://github.com/harbourlark/hyperliquid-cli): Terminal CLI for Hyperliquid perpetuals and vaults
- [tradingview-crypto-webhook](https://github.com/harbourlark/tradingview-crypto-webhook): Self-hosted TradingView alert webhook server across 10 exchanges

More on the underlying TypeScript SDKs at [siebly.io](https://siebly.io), [siebly.com](https://siebly.com), and [docs.siebly.com](https://docs.siebly.com/).

## Licence

MIT
