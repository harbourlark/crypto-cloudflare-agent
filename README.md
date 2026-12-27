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

Clone the repository to run or deploy the Worker. The published npm package ships the compiled library for reuse in other projects (see [Using the library from Node.js](#using-the-library-from-nodejs)); it does not include `wrangler.jsonc` or `src/`, so `wrangler dev` and `wrangler deploy` need the checkout.

```bash
git clone https://github.com/harbourlark/crypto-cloudflare-agent.git
cd crypto-cloudflare-agent
npm install
```

You need Node.js 20 or newer and a Cloudflare account only for deployment. No exchange API keys are required.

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

Each instance name (`desk-1` above) gets its own Durable Object, SQLite database and state, so you can give every user, desk or bot a separate watchlist and alert set. A new instance starts with the default watchlist `BTC`, `ETH`, `SOL`, `HYPE`.

### 3. Deploy to Cloudflare Workers

```bash
npx wrangler login
npm run deploy
```

Wrangler prints the deployed URL, for example `https://crypto-cloudflare-agent.<your-subdomain>.workers.dev`. Swap `http://localhost:8787` for that URL in any request below. The deployed Worker has no authentication of its own, so read [Security and extending to trading](#security-and-extending-to-trading) before sharing the URL.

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
| `PUT`/`POST` | `/watchlist` | `{ "coins": ["BTC", "ETH", "SOL"] }` | Replace the watchlist used by scheduled polling |
| `GET` | `/alerts` | none | List active one-shot price alerts |
| `POST` | `/alerts` | `{ "coin": "BTC", "direction": "above", "targetPrice": 120000 }` | Create a one-shot price alert evaluated against Hyperliquid mids |
| `DELETE` | `/alerts` | `?id=<alert-id>` | Remove an active price alert |
| `GET` | `/snapshots` | `?coin=BTC&limit=100` | Recent persisted price and funding snapshots (up to 1000 rows) |
| `GET` | `/polling` | none | Current polling interval and watchlist |
| `POST` | `/polling` | `?interval=60` | Start recurring polling (10 to 86400 seconds) |
| `DELETE` | `/polling` | none | Stop recurring polling |
| `POST` | `/poll` | none | Trigger an immediate watchlist poll, alert evaluation, and snapshot write (`GET` returns `405`) |

Unknown routes return `404` with the list of valid routes, and `GET /poll` returns `405`. Other unsupported methods on a known route fall through to that route's read handler.

Parameter limits enforced by the HTTP routes:

| Parameter | Default | Allowed range |
| --- | --- | --- |
| `limit` on `/funding` | 10 | 1 to 200 |
| `limit` on `/funding-extremes` | 5 | 1 to 50 |
| `limit` on `/snapshots` | 100 | 1 to 1000 |
| `depth` on `/orderbook` and `/orderbook-imbalance` | 10 | 1 to 100 |
| `minVolume` on `/funding-extremes` | 1000000 | 0 to 100000000000 |
| `interval` on `POST /polling` | 60 | 10 to 86400 seconds |

On the nine spot exchanges, symbols are normalised to the base coin, so `BTC`, `btcusdt` and `BTC-USDT` all resolve to `BTC`. Hyperliquid symbols are resolved separately; see [Hyperliquid symbols](#hyperliquid-symbols). Exchange ids are `hyperliquid`, `binance`, `bybit`, `okx`, `bitget`, `kucoin`, `gateio`, `coinbase`, `kraken` and `htx`.

See [`examples/client.ts`](./examples/client.ts) for a complete runnable script exercising prices, funding, watchlist updates, polling, and alerts.


## Hyperliquid symbols

Hyperliquid coin names are case-sensitive, and spot markets are named differently from perpetuals. Every Hyperliquid symbol the agent or library receives (order books, order book imbalance, funding filters, watchlists, alerts, snapshots, and the Hyperliquid leg of `/prices` and `/spread`) is resolved through the `nameToCoin()` helper of [`@siebly/hyperliquid-api`](https://github.com/sieblyio/hyperliquid-api) before the request is sent. The other nine exchanges keep the base-coin normalisation described above.

| Input | Canonical Hyperliquid coin | Market |
| --- | --- | --- |
| `BTC`, `btc`, `BTC-PERP`, `btc-usdt` | `BTC` | BTC perpetual |
| `kPEPE`, `KPEPE`, `kpepe` | `kPEPE` | kPEPE perpetual |
| `PURR/USDC` | `PURR/USDC` | PURR/USDC spot pair |
| `HYPE/USDC` | `@107` | HYPE/USDC spot pair |
| `@107` | `@107` | HYPE/USDC spot pair |
| `xyz:TSLA`, `XYZ:TSLA` | `xyz:TSLA` | HIP-3 builder DEX perpetual |

Watchlists and alerts store the canonical coin, so a watchlist saved as `["KPEPE", "PURR/USDC", "HYPE/USDC"]` is stored as `["kPEPE", "PURR/USDC", "@107"]`. Polling merges the HIP-3 `allMids` for any builder DEX named in the watchlist or alerts, so `xyz:TSLA` gets a mid price and can trigger alerts. Spot markets have no funding rate, so their `fundingRate1h` and `markPrice` in poll results are `null`. An unknown Hyperliquid market returns a clear error that lists the accepted forms.

```bash
curl "http://localhost:8787/agents/crypto-market-agent/desk-1/orderbook?coin=PURR/USDC&depth=2"
# {"coin":"PURR/USDC","bids":[{"price":0.075497,"size":2851},{"price":0.075476,"size":2838}],"asks":[...],"bestBid":0.075497,"bestAsk":0.075645,...}

curl -X PUT "http://localhost:8787/agents/crypto-market-agent/desk-1/watchlist" \
  -H "content-type: application/json" \
  -d '{"coins":["KPEPE","PURR/USDC","HYPE/USDC","xyz:TSLA","btc-usdt","BTC"]}'
# {"watchlist":["kPEPE","PURR/USDC","@107","xyz:TSLA","BTC"]}
```

## Examples

Both examples are type-checked with `tsc --strict` (`npm run typecheck:examples`).

- [`examples/client.ts`](./examples/client.ts) calls a running Worker over HTTP: prices, spreads, funding, watchlist, polling and alerts.
- [`examples/hyperliquid-symbols.ts`](./examples/hyperliquid-symbols.ts) runs in plain Node.js against `crypto-cloudflare-agent/exchanges` and prints canonical Hyperliquid coins, L2 books, funding including a HIP-3 market, cross-exchange prices for `HYPE/USDC`, and readable errors for an unknown symbol on all 10 exchanges.

```bash
npm run build
npx tsx examples/hyperliquid-symbols.ts
```

Output captured from live public mainnet data on 27 Dec 2026:

```text
Canonical Hyperliquid coins (SDK nameToCoin):
  btc        -> BTC
  BTC-PERP   -> BTC
  kPEPE      -> kPEPE
  KPEPE      -> kPEPE
  PURR/USDC  -> PURR/USDC
  HYPE/USDC  -> @107
  @107       -> @107
  XYZ:TSLA   -> xyz:TSLA

Hyperliquid L2 books (top of book):
  kPEPE      coin=kPEPE      bid=0.003739 ask=0.00374 spread=2.67bps
  PURR/USDC  coin=PURR/USDC  bid=0.075457 ask=0.075518 spread=8.08bps
  HYPE/USDC  coin=@107       bid=68.973 ask=68.974 spread=0.14bps
  xyz:TSLA   coin=xyz:TSLA   bid=392.77 ask=392.83 spread=1.53bps

Readable errors for an unknown symbol on all 10 exchanges:
  hyperliquid Unknown Hyperliquid market "NOTACOINXYZ". Use a perpetual coin such as BTC or kPEPE, a spot pair such as PURR/USDC or HYPE/USDC, a spot index such as @107, or a HIP-3 coin such as xyz:TSLA.
  binance     Invalid symbol.
  bybit       No order book returned for NOTACOINXYZUSDT on Bybit: Not supported symbols
  okx         Instrument ID does not exist.
  bitget      Parameter NOTACOINXYZUSDT does not exist
  kucoin      No order book returned for NOTACOINXYZ-USDT on KuCoin (unknown symbol?)
  gateio      Invalid currency NOTACOINXYZ
  coinbase    valid product_id is required
  kraken      EQuery:Unknown asset pair
  htx         invalid symbol
```

## Example requests and responses

Responses below were captured from `wrangler dev` against live mainnet data, so prices, rates and timestamps will differ when you run them. The base URL is `http://localhost:8787/agents/crypto-market-agent/desk-1`.

**Compare ETH prices on Hyperliquid, Binance and OKX.** Tickers are sorted by spread, tightest first. A venue that fails or times out (10 seconds per venue) is listed in `errors` while the others still return.

```bash
curl "http://localhost:8787/agents/crypto-market-agent/desk-1/prices?symbol=ETH&exchanges=hyperliquid,binance,okx"
```

```json
{
  "symbol": "ETH",
  "tickers": [
    { "exchange": "binance", "market": "ETHUSDT", "symbol": "ETH", "bestBid": 1595, "bestAsk": 1595.01, "midPrice": 1595.005, "spreadBps": 0.06, "latencyMs": 368 },
    { "exchange": "okx", "market": "ETH-USDT", "symbol": "ETH", "bestBid": 1595.14, "bestAsk": 1595.15, "midPrice": 1595.145, "spreadBps": 0.06, "latencyMs": 254 },
    { "exchange": "hyperliquid", "market": "ETH-PERP", "symbol": "ETH", "bestBid": 1594.2, "bestAsk": 1594.3, "midPrice": 1594.25, "spreadBps": 0.63, "latencyMs": 1086 }
  ],
  "errors": []
}
```

**Read Hyperliquid funding for BTC and HYPE.** `fundingRate1h` is the hourly rate as a decimal, and `fundingRateAnnualisedPct` annualises it (`fundingRate1h * 24 * 365 * 100`).

```bash
curl "http://localhost:8787/agents/crypto-market-agent/desk-1/funding?coins=BTC,HYPE&limit=2"
```

```json
[
  { "coin": "BTC", "markPrice": 49737, "oraclePrice": 49757, "midPrice": 49737.5, "fundingRate1h": 0.0000125, "fundingRateAnnualisedPct": 10.95, "openInterest": 50670.1023, "dayNotionalVolumeUsd": 1441418325 },
  { "coin": "HYPE", "markPrice": 69.0356, "oraclePrice": 69.027, "midPrice": 69.0335, "fundingRate1h": 0.0000125, "fundingRateAnnualisedPct": 10.95, "openInterest": 19016658.92, "dayNotionalVolumeUsd": 80083256 }
]
```

**Measure Hyperliquid ETH order book imbalance over the top 5 levels.** `imbalanceRatio` ranges from -1 (all notional on the ask side) to 1 (all on the bid side).

```bash
curl "http://localhost:8787/agents/crypto-market-agent/desk-1/orderbook-imbalance?coin=ETH&depth=5"
```

```json
{ "coin": "ETH", "levelsUsed": 5, "bidNotionalUsd": 1196659.13, "askNotionalUsd": 2539689.91, "imbalanceRatio": -0.3595, "weightedMidPrice": 1594.2188466563457 }
```

**Set a watchlist, add a one-shot alert, and poll once.** The examples in this block use a fresh instance named `desk-3`.

```bash
curl -X PUT -H "content-type: application/json" \
  -d '{"coins":["BTC","ETH","SOL"]}' \
  "http://localhost:8787/agents/crypto-market-agent/desk-3/watchlist"
# {"watchlist":["BTC","ETH","SOL"]}

curl -X POST -H "content-type: application/json" \
  -d '{"coin":"BTC","direction":"above","targetPrice":250000}' \
  "http://localhost:8787/agents/crypto-market-agent/desk-3/alerts"
# HTTP 201
# {"id":"1a698570-6218-452e-98a2-87ec8af11855","coin":"BTC","direction":"above","targetPrice":250000,"createdAt":"2026-12-27T09:51:54.589Z"}

curl -X POST "http://localhost:8787/agents/crypto-market-agent/desk-3/poll"
```

```json
{
  "watchlist": ["BTC", "ETH", "SOL"],
  "prices": [
    { "coin": "BTC", "midPrice": 49729.5, "fundingRate1h": 0.0000125, "markPrice": 49728.5 },
    { "coin": "ETH", "midPrice": 1594.95, "fundingRate1h": 4.088e-7, "markPrice": 1594.9 },
    { "coin": "SOL", "midPrice": 60.3945, "fundingRate1h": 0.0000125, "markPrice": 60.395 }
  ],
  "lastTriggered": [],
  "pollingIntervalSeconds": null,
  "lastUpdatedAt": "2026-12-27T09:51:55.122Z",
  "lastError": null
}
```

**Start and stop scheduled polling.** Starting polling runs one poll immediately, then repeats on the interval through the Durable Object scheduler.

```bash
curl -X POST "http://localhost:8787/agents/crypto-market-agent/desk-3/polling?interval=60"
# HTTP 201
# {"scheduleId":"CLbm4s-1T","intervalSeconds":60}

curl "http://localhost:8787/agents/crypto-market-agent/desk-3/snapshots?coin=BTC&limit=2"
```

```json
[
  { "coin": "BTC", "mid_price": 49729.5, "mark_price": 49728.5, "funding_rate_1h": 0.0000125, "captured_at": "2026-12-27T09:51:55.753Z" },
  { "coin": "BTC", "mid_price": 49729.5, "mark_price": 49728.5, "funding_rate_1h": 0.0000125, "captured_at": "2026-12-27T09:51:55.122Z" }
]
```

```bash
curl -X DELETE "http://localhost:8787/agents/crypto-market-agent/desk-3/polling"
# {"cancelled":1}
```

**Validation errors** return `400` with a readable message:

```bash
curl "http://localhost:8787/agents/crypto-market-agent/desk-1/prices?exchanges=foo"
# {"error":"Unknown exchange \"foo\". Supported: hyperliquid, binance, bybit, okx, bitget, kucoin, gateio, coinbase, kraken, htx"}

curl "http://localhost:8787/agents/crypto-market-agent/desk-1/orderbook?depth=500"
# {"error":"depth must be an integer between 1 and 100"}
```

### Example prompts for AI assistants

When an AI coding assistant or chat client calls this Worker as an HTTP tool, these prompts map directly onto routes:

| Prompt | Request |
| --- | --- |
| "Compare the BTC price on Hyperliquid, Binance and Coinbase" | `GET /prices?symbol=BTC&exchanges=hyperliquid,binance,coinbase` |
| "Which venue has the tightest BTC spread right now?" | `GET /spread?symbol=BTC` |
| "What is the current Hyperliquid funding rate for HYPE?" | `GET /funding?coins=HYPE&limit=1` |
| "Show the Hyperliquid perps with the most negative funding and over $50M daily volume" | `GET /funding-extremes?minVolume=50000000&limit=5` |
| "Is the ETH order book on Hyperliquid bid or ask heavy?" | `GET /orderbook-imbalance?coin=ETH&depth=10` |
| "Watch BTC, ETH and SOL every minute and alert me if BTC goes above 250000" | `PUT /watchlist`, `POST /alerts`, `POST /polling?interval=60` |
| "Show the last 100 BTC snapshots" | `GET /snapshots?coin=BTC&limit=100` |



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

`clearLastError()` is available over RPC only; it has no HTTP route.

A minimal browser or Node client using `AgentClient` from the `agents` package:

```ts
import { AgentClient } from 'agents/client';
import type { CryptoMarketAgent } from 'crypto-cloudflare-agent';

const client = new AgentClient<CryptoMarketAgent>({
  agent: 'crypto-market-agent',
  name: 'desk-1',
  host: 'localhost:8787',
});

const funding = await client.call('getHyperliquidFunding', [['BTC', 'ETH'], 2]);
console.log(funding);
```



## Using the library from Node.js

The exchange adapters, analytics and state helpers also run in plain Node.js 20+, which is how `npm run smoke` works. The package root re-exports `CryptoMarketAgent`, and that module imports `cloudflare:workers`, which Node cannot load. Import the Node-safe subpaths instead:

```bash
npm install crypto-cloudflare-agent
```

```ts
import { compareTickers, fetchHyperliquidFunding } from 'crypto-cloudflare-agent/exchanges';
import { summariseCrossExchangeSpread } from 'crypto-cloudflare-agent/analytics';

const compared = await compareTickers('SOL', ['hyperliquid', 'kraken']);
console.log(summariseCrossExchangeSpread(compared));

const funding = await fetchHyperliquidFunding(['BTC', 'ETH'], 2);
console.log(funding);
```

| Subpath | Contents |
| --- | --- |
| `crypto-cloudflare-agent` | Everything, including `CryptoMarketAgent` (Workers and Durable Objects only) |
| `crypto-cloudflare-agent/exchanges` | `compareTickers`, `fetchTicker`, `fetchExchangeOrderBook`, `fetchHyperliquidFunding`, `fetchHyperliquidL2Book`, `fetchHyperliquidClearinghouse`, `fetchHyperliquidMids`, `streamHyperliquidAllMids`, `EXCHANGE_DESCRIPTORS` |
| `crypto-cloudflare-agent/analytics` | `summariseCrossExchangeSpread`, `rankFundingExtremes`, `computeOrderBookImbalance` |
| `crypto-cloudflare-agent/state` | `DEFAULT_WATCHLIST`, `MAX_SNAPSHOT_ROWS`, alert evaluation and watchlist helpers |

The Hyperliquid helpers `fetchHyperliquidFunding`, `fetchHyperliquidL2Book`, `fetchHyperliquidClearinghouse` and `fetchHyperliquidMids` take an optional trailing `testnet` argument, and `streamHyperliquidAllMids` accepts `testnet: true`. All default to mainnet. The deployed agent always reads Hyperliquid mainnet.

The live `allMids` WebSocket stream is exposed through `streamHyperliquidAllMids()` in the library and checked by the smoke test. The agent's scheduled polling uses the `allMids` REST snapshot on each poll.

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

Out of the box, every route in this agent uses public market data and read-only clearinghouse endpoints, so no API keys or private keys are needed. `/positions` reads public on-chain account state for any address and never needs a key.

The Worker ships without authentication. Anyone who knows a deployed URL and an instance name can read and change that instance's watchlist, alerts and polling schedule, and frequent polling keeps the Durable Object active. Before deploying somewhere public, put the Worker behind authentication, for example Cloudflare Access or a bearer token check in the default `fetch` handler.

If you extend the agent with authenticated order placement or account endpoints:

- Store credentials exclusively in Wrangler secrets, never in `wrangler.jsonc`, `.dev.vars` committed to git, or source files:

  ```bash
  npx wrangler secret put HYPERLIQUID_PRIVATE_KEY
  npx wrangler secret list
  ```

  For local development, put secrets in `.dev.vars`, which is already listed in `.gitignore`. Read them from `env` inside the agent.
- For Hyperliquid, use a dedicated API (agent) wallet rather than your main wallet private key. Agent wallets can sign trades and cannot withdraw.
- For exchange API keys, configure strict IP whitelists where the exchange supports them, and grant only the minimum permissions the agent needs (read and trade). Never grant withdrawal permission to a key used by an agent.
- Build and test authenticated features against testnet or exchange sandbox environments first. The Hyperliquid helpers accept `testnet: true`, and the Siebly SDKs document testnet options for each exchange, for example [docs.siebly.com/hyperliquid/](https://docs.siebly.com/hyperliquid/).
- Require authentication on every route that can place, amend or cancel orders.

## Troubleshooting and FAQ

- **`workerd` cache mode errors**: Cloudflare Workers only accepts `cache: 'no-store'` on `fetch`. Every Siebly client in `src/exchanges.ts` passes `{ fetchOptions: { cache: 'no-store' } }` so the exact same code runs in both Node and Workers.
- **`nodejs_compat` flag**: Keep `"compatibility_flags": ["nodejs_compat"]` enabled in `wrangler.jsonc` so Node built-ins used by dependencies resolve cleanly inside Workers.
- **SQLite migration on first deploy**: `wrangler.jsonc` includes `"new_sqlite_classes": ["CryptoMarketAgent"]` under `migrations`. Keep that tag intact when deploying to a new Cloudflare account.
- **`Only URLs with a scheme in: file, data, and node are supported ... Received protocol 'cloudflare:'`**: Node tried to load the package root, which pulls in the agent class. Import `crypto-cloudflare-agent/exchanges`, `crypto-cloudflare-agent/analytics` or `crypto-cloudflare-agent/state` from Node instead.
- **`404` with `Use /agents/crypto-market-agent/<name>/<route>`**: The request did not match an agent route. Check the path starts with `/agents/crypto-market-agent/` followed by an instance name and a route such as `/health`. The bare Worker URL returns this message.
- **`404` with a `routes` list**: The instance was found, and the last path segment is not a known route. Use one of the routes in the list.
- **An alert never fires**: Alerts are checked only when a poll runs. Start polling with `POST /polling?interval=60` or call `POST /poll`. Alerts compare against the Hyperliquid mid price, and a triggered alert is removed because alerts are one-shot. Triggered alerts appear in `lastTriggered` in the agent state (the latest 20).
- **Snapshots are empty**: Snapshots are written by polls. Run `POST /poll` or start polling, then query `GET /snapshots?coin=BTC`. The database keeps the most recent 5,000 snapshot rows across all coins.
- **A price is missing for one exchange**: Look in the `errors` array of the `/prices` response. Common causes are a coin that is not listed on that venue's USDT or USD spot market, or a venue timing out after 10 seconds.
- **Unknown symbols showed `[object Object]`**: fixed. Exchange errors in the `errors` array are now readable messages from the exchange, such as `Invalid symbol.` on Binance or `invalid symbol` on HTX, and unknown Bybit or KuCoin symbols no longer fail with an internal property error.
- **Kraken shows `XBTUSD`**: Kraken uses `XBT` for Bitcoin. Pass `symbol=BTC` as usual; the adapter maps it to the Kraken pair.
- **Port 8787 is already in use**: Run `npx wrangler dev --port 8788` and adjust the URLs.
- **Do I need exchange API keys?** No. Every route uses public endpoints.
- **Does the agent place orders?** No. It reads market data and public account state, and stores watchlists, alerts and snapshots.

## Related projects

- [hyperliquid-api-mcp](https://github.com/harbourlark/hyperliquid-api-mcp): Hyperliquid MCP server for Claude, Cursor, and Windsurf
- [crypto-exchange-mcp-server](https://github.com/harbourlark/crypto-exchange-mcp-server): Multi-exchange MCP server across all 10 Siebly SDKs
- [crypto-ai-sdk-tools](https://github.com/harbourlark/crypto-ai-sdk-tools): Typed Vercel AI SDK tools for crypto market data across 10 exchanges
- [hyperliquid-cli](https://github.com/harbourlark/hyperliquid-cli): Terminal CLI for Hyperliquid perpetuals and vaults
- [tradingview-crypto-webhook](https://github.com/harbourlark/tradingview-crypto-webhook): Self-hosted TradingView alert webhook server across 10 exchanges

More on the underlying TypeScript SDKs at [siebly.io](https://siebly.io), [siebly.com](https://siebly.com), and [docs.siebly.com](https://docs.siebly.com/).

## Licence

MIT
