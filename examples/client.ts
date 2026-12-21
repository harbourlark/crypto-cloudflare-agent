/**
 * Example HTTP client against a running crypto-cloudflare-agent Worker
 * (local `npx wrangler dev` on port 8787, or your deployed workers.dev URL).
 *
 * Run with:
 *   AGENT_URL=http://localhost:8787/agents/crypto-market-agent/desk-1 npx tsx examples/client.ts
 */

const baseUrl =
  process.env.AGENT_URL ?? 'http://localhost:8787/agents/crypto-market-agent/desk-1';

async function getJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${baseUrl}${path}`, init);
  const body = await res.json();
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}: ${JSON.stringify(body)}`);
  }
  return body as T;
}

async function main(): Promise<void> {
  // 1. Compare BTC best bid/ask across selected exchanges
  const prices = await getJson('/prices?symbol=BTC&exchanges=hyperliquid,binance,okx,coinbase');
  console.log('Cross-exchange prices:', prices);

  // 1b. Summarise best bid/ask, tightest spread, and cross-venue dispersion
  const spread = await getJson('/spread?symbol=BTC&exchanges=hyperliquid,binance,okx,coinbase');
  console.log('Spread summary:', spread);

  // 2. Fetch live Hyperliquid perpetual funding rates and volume-filtered extremes
  const fundingExtremes = await getJson('/funding-extremes?minVolume=1000000&limit=3');
  console.log('Hyperliquid funding extremes:', fundingExtremes);
  const funding = await getJson('/funding?coins=BTC,ETH,SOL,HYPE&limit=4');
  console.log('Hyperliquid funding:', funding);

  // 3. Configure the Durable Object watchlist and start 30-second scheduled polling
  await getJson('/watchlist', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ coins: ['BTC', 'ETH', 'SOL', 'HYPE'] }),
  });

  const polling = await getJson('/polling?interval=30', { method: 'POST' });
  console.log('Polling started:', polling);

  // 4. Add a one-shot price alert stored in Durable Object SQLite
  const alert = await getJson('/alerts', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ coin: 'BTC', direction: 'above', targetPrice: 250_000 }),
  });
  console.log('Alert created:', alert);
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
