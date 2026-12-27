import { RestClient as HyperliquidClient } from '@siebly/hyperliquid-api';

const requestOptions = { fetchOptions: { cache: 'no-store' as const } };
const clients = new Map<boolean, HyperliquidClient>();

function metadataClient(testnet: boolean): HyperliquidClient {
  let client = clients.get(testnet);
  if (!client) {
    client = new HyperliquidClient({ testnet }, requestOptions);
    clients.set(testnet, client);
  }
  return client;
}

export const HYPERLIQUID_SYMBOL_HINT =
  'Use a perpetual coin such as BTC or kPEPE, a spot pair such as PURR/USDC or HYPE/USDC, a spot index such as @107, or a HIP-3 coin such as xyz:TSLA.';

async function tryNameToCoin(client: HyperliquidClient, name: string): Promise<string | null> {
  try {
    return await client.nameToCoin(name);
  } catch (err) {
    if (err instanceof RangeError) return null;
    throw err;
  }
}

/**
 * Resolve a user supplied Hyperliquid symbol to the canonical coin name through the
 * SDK `nameToCoin()`. `KPEPE` and `kpepe` become `kPEPE`, `HYPE/USDC` becomes `@107`,
 * `XYZ:TSLA` becomes `xyz:TSLA` and `PURR/USDC` stays the spot pair. Quote and PERP
 * suffixes (`BTC-PERP`, `ETHUSDC`, `btc-usdt`) are stripped only when the full name is
 * not itself a Hyperliquid market, so spot pairs keep their `/USDC` suffix.
 *
 * If asset metadata cannot be loaded (network failure), the trimmed input is returned
 * unchanged so a transient metadata outage does not break market data requests.
 */
export async function resolveHyperliquidCoin(rawSymbol: string, testnet = false): Promise<string> {
  const trimmed = rawSymbol.trim();
  if (!trimmed) throw new Error('Coin is required');
  const client = metadataClient(testnet);
  try {
    const direct = await tryNameToCoin(client, trimmed);
    if (direct) return direct;
    const upper = trimmed.toUpperCase();
    const candidates: string[] = [];
    if (upper !== trimmed) candidates.push(upper);
    const withoutPerp = upper.replace(/[-_/]?PERP$/, '');
    if (withoutPerp && withoutPerp !== upper) candidates.push(withoutPerp);
    if (!upper.includes('/')) {
      const withoutQuote = withoutPerp.replace(/[-/_]?(USDT|USDC|USD)$/, '');
      if (withoutQuote && withoutQuote !== withoutPerp) candidates.push(withoutQuote);
    }
    for (const candidate of candidates) {
      const resolved = await tryNameToCoin(client, candidate);
      if (resolved) return resolved;
    }
  } catch {
    return trimmed;
  }
  throw new Error(`Unknown Hyperliquid market "${trimmed}". ${HYPERLIQUID_SYMBOL_HINT}`);
}

/** True for Hyperliquid spot markets: named pairs such as PURR/USDC and spot indexes such as @107. */
export function isHyperliquidSpotCoin(coin: string): boolean {
  return coin.includes('/') || coin.startsWith('@');
}

/** HIP-3 builder DEX name for coins such as `xyz:TSLA`, otherwise null. */
export function hyperliquidHip3Dex(coin: string): string | null {
  const colon = coin.indexOf(':');
  return colon > 0 ? coin.slice(0, colon) : null;
}

/** Human readable market label for a canonical Hyperliquid coin. */
export function hyperliquidMarketLabel(coin: string): string {
  if (isHyperliquidSpotCoin(coin)) return coin;
  if (coin.startsWith('#')) return coin;
  return `${coin}-PERP`;
}
