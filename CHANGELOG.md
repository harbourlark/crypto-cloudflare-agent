# Changelog

All notable changes to `crypto-cloudflare-agent` are documented in this file.

## [Unreleased]

### Fixed
- Hyperliquid symbols are resolved through the SDK `nameToCoin()` helper instead of being upper-cased. `KPEPE` now maps to `kPEPE`, `PURR/USDC` reads the PURR/USDC spot pair instead of the PURR perpetual, `HYPE/USDC` reads the spot market `@107`, and `XYZ:TSLA` maps to `xyz:TSLA`. This applies to order books, order book imbalance, funding filters, watchlists, alerts, snapshots and the Hyperliquid leg of cross-exchange prices.
- Watchlists no longer strip the `/USDC` suffix from spot pairs before storing them.
- Funding lookups and polling now include HIP-3 builder DEX markets such as `xyz:TSLA`, including their `allMids` prices for alerts.
- Exchange failures returned as plain objects are reported as readable messages instead of `[object Object]`; unknown Bybit and KuCoin symbols no longer fail with internal property access errors.

### Added
- `resolveHyperliquidCoin()`, `hyperliquidMarketLabel()`, `isHyperliquidSpotCoin()`, `hyperliquidHip3Dex()`, `canonicalHyperliquidCoins()` and `formatExchangeError()` exported from `crypto-cloudflare-agent/exchanges`.
- `examples/hyperliquid-symbols.ts`, `tsconfig.examples.json` and `npm run typecheck:examples`.
- README section on Hyperliquid symbols and examples with captured live output.

### Earlier unreleased changes

### Added
- Node-safe package subpaths `crypto-cloudflare-agent/exchanges`, `crypto-cloudflare-agent/analytics` and `crypto-cloudflare-agent/state`, so the exchange adapters and helpers can be imported from plain Node.js without loading the agent class.

### Changed
- README: corrected the quick start (the npm package does not ship `wrangler.jsonc` or `src/`), added example requests and responses captured from `wrangler dev`, HTTP parameter limits, example prompts mapped to routes, an `AgentClient` WebSocket RPC snippet, Node.js library usage, deployment authentication guidance, and an expanded troubleshooting and FAQ section.

## [0.2.0] - 2026-12-21

### Added
- Pure analytics module (`src/analytics.ts`, exported from package root):
  - `summariseCrossExchangeSpread()` for best bid/ask venue, tightest/widest spread, and cross-venue mid-price dispersion in basis points.
  - `rankFundingExtremes()` for 24h notional volume-filtered top positive and negative Hyperliquid perpetual funding rates.
  - `computeOrderBookImbalance()` for top-N bid/ask notional volume imbalance `[-1, 1]` and top-of-book weighted mid price.
- New `@callable()` WebSocket RPC methods and HTTP routes on `CryptoMarketAgent`:
  - `GET /spread` (`getSpreadSummary`)
  - `GET /funding-extremes` (`getFundingExtremes`)
  - `GET /orderbook-imbalance` (`getOrderbookImbalance`)
  - `POST /poll` (`triggerPoll`) and `clearLastError()`
- Deterministic `node:test` unit test suite (`test/agent.test.mjs`, 15 tests) wired into `npm test`, `prepublishOnly`, and GitHub Actions CI.
- Live mainnet smoke test step 9 verifying all three analytics helpers against live exchange data.

## [0.1.1] - 2026-12-20

### Added
- `GET /watchlist` and `PUT /watchlist` HTTP routes for inspecting and updating the Durable Object watchlist.
- Optional `?exchanges=hyperliquid,binance,...` query parameter on `GET /prices` and `exchanges` parameter on `getPrices()`.
- Runnable HTTP client example in `examples/client.ts`.
- `SECURITY.md`, `CONTRIBUTING.md`, and `CHANGELOG.md`.
- Expanded `npm run smoke` suite (8 live mainnet and validation checks).

### Changed
- Lazily reuse per-exchange Siebly REST clients in `src/exchanges.ts` instead of instantiating a new client on every call.
- Deduplicate exchange lists and reject blank symbols or invalid EVM addresses cleanly.
- Return `400 Bad Request` for invalid query parameters, invalid JSON bodies, unknown exchanges, or invalid EVM addresses, reserving `502 Bad Gateway` for upstream exchange errors.
- Expanded `README.md` with architecture diagram, full HTTP and `@callable` RPC reference, all 10 active Siebly SDKs, security guidance, and troubleshooting.

## [0.1.0] - 2026-12-20

### Added
- Initial release of `CryptoMarketAgent` on the Cloudflare Agents SDK with Durable Object SQLite storage, scheduled polling, one-shot price alerts, and 10-exchange market data via Siebly TypeScript SDKs.
