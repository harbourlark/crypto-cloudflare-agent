# crypto-cloudflare-agent

A stateful crypto market data agent for Cloudflare Workers, built on the [Cloudflare Agents SDK](https://developers.cloudflare.com/agents/) and the Siebly TypeScript SDKs. It covers 10 exchanges, with Hyperliquid as the main real-time perpetuals venue.

Each agent instance is a Durable Object with its own SQLite database. It keeps a watchlist, one-shot price alerts and a history of price and funding snapshots, polls on a schedule, and pushes state to connected clients over WebSocket. The same methods are available as typed RPC calls and as plain JSON over HTTP.

Every exchange call goes through the official Siebly SDKs, so there are no hand-written REST requests, signing code or hardcoded endpoints to maintain. Docs for all of them live at [docs.siebly.com](https://docs.siebly.com/), and the Hyperliquid guide is at [docs.siebly.com/hyperliquid](https://docs.siebly.com/hyperliquid/).

## Features

- Best bid/ask snapshot for any coin across Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX
- Hyperliquid perpetual funding rates, mark, oracle and mid prices, open interest and 24h volume
- Hyperliquid L2 order book depth
- Read-only Hyperliquid clearinghouse state for any wallet or vault (for example the HLP vault)
- Live Hyperliquid `allMids` WebSocket helper
- Durable SQLite tables for watchlist, alerts and snapshots (`this.sql`)
- Recurring polling with `this.scheduleEvery`, alert evaluation and state broadcast with `this.setState`
- `@callable()` RPC methods plus JSON HTTP routes via `routeAgentRequest`
- Zero-credential live smoke test that runs in plain Node

## Quickstart

```bash
git clone https://github.com/harbourlark/crypto-cloudflare-agent.git
cd crypto-cloudflare-agent
npm install

# live mainnet checks, no Cloudflare account or API keys needed
npm run smoke

# run the Worker and Durable Object locally
npx wrangler dev

# deploy to your Cloudflare account
npx wrangler deploy
```

With `wrangler dev` running, try:

```bash
B=http://localhost:8787/agents/crypto-market-agent/demo
curl "$B/prices?symbol=BTC"
curl "$B/funding?coins=BTC,ETH,HYPE"
curl "$B/orderbook?coin=ETH&depth=10"
curl -X POST "$B/alerts" -H 'content-type: application/json' \
  -d '{"coin":"BTC","direction":"above","targetPrice":100000}'
curl -X POST "$B/polling?interval=60"
curl "$B/health"
```

`demo` is the instance name. Any name gives you a separate agent with its own database, so one agent per user, desk or strategy works well.

## API

| RPC method (`@callable`) | HTTP route | Description |
| --- | --- | --- |
| `getPrices(symbol)` | `GET /prices?symbol=BTC` | Best bid/ask, mid and spread across all 10 exchanges |
| `getHyperliquidFunding(coins?, limit?)` | `GET /funding?coins=BTC,ETH&limit=10` | Funding rates, mark and oracle prices |
| `getOrderbook(coin, depth?)` | `GET /orderbook?coin=ETH&depth=10` | Hyperliquid L2 book |
| `getPositions(address)` | `GET /positions?address=0x...` | Clearinghouse state for a wallet or vault |
| `getSnapshots(coin, limit?)` | `GET /snapshots?coin=BTC` | Persisted price and funding history |
| `addAlert(coin, direction, targetPrice)` | `POST /alerts` | One-shot alert, `above` or `below` |
| `listAlerts()` | `GET /alerts` | Active alerts |
| `removeAlert(id)` | `DELETE /alerts?id=...` | Remove an alert |
| `setWatchlist(coins)` / `getWatchlist()` | `GET /polling` | Coins refreshed by polling |
| `startPolling(intervalSeconds)` | `POST /polling?interval=60` | Start recurring refresh (minimum 10s) |
| `stopPolling()` | `DELETE /polling` | Cancel polling |
| | `GET /health` | Current agent state |

HTTP routes live under `/agents/crypto-market-agent/<name>/`.

From a browser or another Worker, the RPC methods can be called over WebSocket with the `agents` client:

```ts
import { AgentClient } from 'agents/client';

const agent = new AgentClient({ agent: 'crypto-market-agent', name: 'demo', host: 'localhost:8787' });
agent.onStateUpdate = (state) => console.log(state.prices, state.lastTriggered);

const funding = await agent.call('getHyperliquidFunding', [['BTC', 'ETH']]);
await agent.call('addAlert', ['ETH', 'below', 1500]);
await agent.call('startPolling', [30]);
```

## Architecture

```
src/
  exchanges.ts  Siebly SDK clients: multi-exchange tickers, Hyperliquid funding, L2 book,
                clearinghouse state, allMids WebSocket
  state.ts      Pure helpers: initial state, alert creation and evaluation, state updates
  agent.ts      CryptoMarketAgent (Agent<Env, MarketAgentState>), SQLite tables, @callable
                methods, scheduled polling, onRequest routes, default Worker fetch handler
  types.ts      Shared exchange, alert and state types
  index.ts      Barrel export
  smoke.ts      Live mainnet smoke test for Node
wrangler.jsonc  Worker, Durable Object binding and SQLite migration
```

The flow on each scheduled tick:

1. Read the watchlist from SQLite
2. Fetch Hyperliquid mids and funding through `@siebly/hyperliquid-api`
3. Insert a snapshot row per coin and trim old rows
4. Evaluate alerts against the mids, delete the ones that fired
5. `setState` with fresh prices and triggered alerts, which syncs to every connected client

### Running the SDKs inside Workers

The Siebly REST clients run unchanged in workerd with `nodejs_compat`. Their HTTP layer uses `fetch` there, and workerd only accepts the `no-store` cache mode, so `exchanges.ts` passes `{ fetchOptions: { cache: 'no-store' } }` as the request options for every client. The same code path is used by the Node smoke test.

## SDKs used

| Exchange | Package | Repository |
| --- | --- | --- |
| Hyperliquid | [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) | [sieblyio/hyperliquid-api](https://github.com/sieblyio/hyperliquid-api) |
| Binance | [`binance`](https://www.npmjs.com/package/binance) | [sieblyio/binance](https://github.com/sieblyio/binance) |
| Bybit | [`bybit-api`](https://www.npmjs.com/package/bybit-api) | [sieblyio/bybit-api](https://github.com/sieblyio/bybit-api) |
| OKX | [`okx-api`](https://www.npmjs.com/package/okx-api) | [sieblyio/okx-api](https://github.com/sieblyio/okx-api) |
| Bitget | [`bitget-api`](https://www.npmjs.com/package/bitget-api) | [sieblyio/bitget-api](https://github.com/sieblyio/bitget-api) |
| KuCoin | [`kucoin-api`](https://www.npmjs.com/package/kucoin-api) | [sieblyio/kucoin-api](https://github.com/sieblyio/kucoin-api) |
| Gate.io | [`gateio-api`](https://www.npmjs.com/package/gateio-api) | [sieblyio/gateio-api](https://github.com/sieblyio/gateio-api) |
| Coinbase | [`coinbase-api`](https://www.npmjs.com/package/coinbase-api) | [sieblyio/coinbase-api](https://github.com/sieblyio/coinbase-api) |
| Kraken | [`@siebly/kraken-api`](https://www.npmjs.com/package/@siebly/kraken-api) | [sieblyio/kraken-api](https://github.com/sieblyio/kraken-api) |
| HTX | [`@siebly/htx-api`](https://www.npmjs.com/package/@siebly/htx-api) | [sieblyio/htx-api](https://github.com/sieblyio/htx-api) |

More about the SDKs at [siebly.io](https://siebly.io) and [siebly.com](https://siebly.com).

## Extending to trading

Everything here is public market data, so no keys are needed. The same SDK clients also cover authenticated trading and account endpoints. If you add them, keep secrets in Wrangler secrets (`npx wrangler secret put`), use dedicated Hyperliquid API (agent) wallets rather than your main wallet key, and for exchange API keys always set strict IP whitelists and grant only the minimum permissions the agent needs.

## Licence

MIT
