/**
 * Resolve Hyperliquid symbols with the Siebly SDK nameToCoin() helper and read live
 * order books, funding and cross-exchange prices from plain Node.js.
 *
 * Run from the repository root:
 *   npm run build
 *   npx tsx examples/hyperliquid-symbols.ts
 *
 * Or against the published package:
 *   npm install crypto-cloudflare-agent
 *   npx tsx hyperliquid-symbols.ts
 */
import {
  compareTickers,
  fetchHyperliquidFunding,
  fetchHyperliquidL2Book,
  resolveHyperliquidCoin,
} from 'crypto-cloudflare-agent/exchanges';

const inputs = ['btc', 'BTC-PERP', 'kPEPE', 'KPEPE', 'PURR/USDC', 'HYPE/USDC', '@107', 'XYZ:TSLA'];

async function main(): Promise<void> {
  console.log('Canonical Hyperliquid coins (SDK nameToCoin):');
  for (const input of inputs) {
    console.log('  ' + input.padEnd(10) + ' -> ' + (await resolveHyperliquidCoin(input)));
  }

  console.log('\nHyperliquid L2 books (top of book):');
  for (const input of ['kPEPE', 'PURR/USDC', 'HYPE/USDC', 'xyz:TSLA']) {
    const book = await fetchHyperliquidL2Book(input, 5);
    console.log(
      '  ' + input.padEnd(10) + ' coin=' + book.coin.padEnd(10) + ' bid=' + book.bestBid + ' ask=' + book.bestAsk + ' spread=' + book.spreadBps + 'bps',
    );
  }

  console.log('\nHyperliquid funding, including a HIP-3 market:');
  for (const row of await fetchHyperliquidFunding(['BTC', 'KPEPE', 'xyz:TSLA'], 3)) {
    console.log('  ' + row.coin.padEnd(10) + ' mark=' + row.markPrice + ' funding1h=' + row.fundingRate1h);
  }

  console.log('\nCross-exchange prices for HYPE/USDC (Hyperliquid reads the spot market):');
  const compared = await compareTickers('HYPE/USDC');
  for (const t of compared.tickers) {
    console.log('  ' + t.exchange.padEnd(12) + t.market.padEnd(12) + ' mid=' + t.midPrice);
  }

  console.log('\nReadable errors for an unknown symbol on all 10 exchanges:');
  const unknown = await compareTickers('NOTACOINXYZ');
  for (const e of unknown.errors) {
    console.log('  ' + e.exchange.padEnd(12) + e.message);
  }
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
