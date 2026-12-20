# Changelog

All notable changes to `crypto-cloudflare-agent` are documented in this file.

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
