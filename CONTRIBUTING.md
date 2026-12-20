# Contributing

Contributions that keep `crypto-cloudflare-agent` small, strict TypeScript, and compatible with both Cloudflare Workers (`workerd`) and Node 20+ are welcome.

## Development workflow

1. Fork the repository and create a feature branch from `main`.
2. Keep exchange requests routed through the official Siebly SDKs (no hardcoded exchange REST or WebSocket URLs).
3. Run the verification checks before opening a pull request:

```bash
npm run typecheck
npm run build
npm run smoke
```

4. Keep commits focused and describe any HTTP route or `@callable` RPC changes clearly in your pull request.
