# Security Policy

## Scope

`crypto-cloudflare-agent` uses public market data and read-only clearinghouse endpoints by default and does not store or transmit API keys or wallet private keys.

If you extend this template with authenticated endpoints:

- Store credentials in Cloudflare Wrangler secrets (`npx wrangler secret put`).
- Use dedicated Hyperliquid API (agent) wallets instead of main wallet keys.
- Set strict IP whitelists and grant only the minimum API key permissions required (never enable withdrawals for trading or monitoring agents).
- Gate public Worker endpoints behind authentication before exposing state-mutating or order-placing actions.

## Reporting a vulnerability

If you discover a security issue in this repository, please open a private security advisory on GitHub or report it via the repository's issues page without publishing sensitive details or live credentials.
