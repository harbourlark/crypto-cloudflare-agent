import { ALL_EXCHANGES } from './types.js';
import {
  compareTickers,
  EXCHANGE_DESCRIPTORS,
  fetchHyperliquidClearinghouse,
  fetchHyperliquidFunding,
  fetchHyperliquidL2Book,
  isValidEvmAddress,
  streamHyperliquidAllMids,
} from './exchanges.js';
import {
  computeOrderBookImbalance,
  rankFundingExtremes,
  summariseCrossExchangeSpread,
} from './analytics.js';
import { applyPriceUpdate, createAlert, createInitialState, evaluateAlerts } from './state.js';

const HLP_VAULT = '0xdfc24b077bc1425ad1dea75bcb6f8158e10df303';
let failures = 0;

function check(label: string, ok: boolean, detail = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  ${detail}` : ''}`);
  if (!ok) failures++;
}

async function step(label: string, fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
  } catch (err) {
    check(label, false, err instanceof Error ? err.message : String(err));
  }
}

async function main(): Promise<void> {
  console.log('crypto-cloudflare-agent smoke test (live mainnet, no keys)\n');

  await step('1. agent class and state helpers', async () => {
    // The agent module imports cloudflare:workers, which only resolves inside workerd.
    // Node can still check the helpers it relies on; the class itself is bundled by wrangler.
    const state = createInitialState();
    const above = createAlert('btc-usdt', 'above', 50_000);
    const below = createAlert('ETH', 'below', 1);
    const hits = evaluateAlerts([above, below], { BTC: '60000', ETH: '3000' });
    const next = applyPriceUpdate(state, [], hits);
    check(
      '1. alert evaluation and state helpers',
      above.coin === 'BTC' && hits.length === 1 && hits[0]?.id === above.id && next.lastTriggered.length === 1,
      `watchlist=${state.watchlist.join(',')} triggered=${hits.map((h) => h.coin).join(',')}`,
    );
  });

  await step('2. prices across 10 exchanges', async () => {
    const res = await compareTickers('BTC');
    for (const t of res.tickers) {
      console.log(`      ${t.exchange.padEnd(12)} ${t.market.padEnd(10)} mid=${t.midPrice.toFixed(2)} spread=${t.spreadBps}bps ${t.latencyMs}ms`);
    }
    for (const e of res.errors) console.log(`      ${e.exchange.padEnd(12)} ERROR ${e.message}`);
    check('2. BTC prices across exchanges', res.tickers.length === ALL_EXCHANGES.length, `${res.tickers.length}/${EXCHANGE_DESCRIPTORS.length} ok`);
  });

  await step('3. Hyperliquid funding', async () => {
    const rows = await fetchHyperliquidFunding(['BTC', 'ETH', 'SOL', 'HYPE'], 4);
    for (const r of rows) {
      console.log(`      ${r.coin.padEnd(6)} mark=${r.markPrice} oracle=${r.oraclePrice} funding1h=${r.fundingRate1h} (${r.fundingRateAnnualisedPct}% apr)`);
    }
    check('3. Hyperliquid funding and mark prices', rows.length > 0 && rows.every((r) => r.markPrice > 0), `${rows.length} coins`);
  });

  await step('4. Hyperliquid L2 book', async () => {
    const book = await fetchHyperliquidL2Book('ETH', 5);
    check('4. Hyperliquid ETH L2 book', book.bids.length > 0 && book.asks.length > 0,
      `bid=${book.bestBid} ask=${book.bestAsk} spread=${book.spreadBps}bps levels=${book.bids.length}/${book.asks.length}`);
  });

  await step('5. HLP vault clearinghouse', async () => {
    const s = await fetchHyperliquidClearinghouse(HLP_VAULT);
    check('5. HLP vault clearinghouse state', s.accountValue > 0,
      `accountValue=${s.accountValue.toFixed(2)} positions=${s.positions.length} marginUsed=${s.totalMarginUsed.toFixed(2)}`);
  });

  await step('6. Hyperliquid allMids WebSocket', async () => {
    let stream: Awaited<ReturnType<typeof streamHyperliquidAllMids>> | undefined;
    const mids = await new Promise<Record<string, string>>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('no allMids update within 20s')), 20_000);
      streamHyperliquidAllMids({
        onMids: (m) => {
          clearTimeout(timer);
          resolve(m);
        },
        onError: reject,
      }).then((s) => (stream = s), reject);
    });
    stream?.close();
    check('6. live allMids update received and socket closed', Number(mids.BTC) > 0,
      `BTC=${mids.BTC} ETH=${mids.ETH} coins=${Object.keys(mids).length}`);
  });

  await step('7. exchange subset deduplication', async () => {
    const subset = await compareTickers('ETH', ['hyperliquid', 'hyperliquid', 'binance']);
    check(
      '7. deduplicated exchange subset',
      subset.tickers.length + subset.errors.length === 2 && subset.tickers.length === 2,
      `returned=${subset.tickers.map((t) => t.exchange).join(',')}`,
    );
  });

  await step('8. input validation guards', async () => {
    let blankRejected = false;
    try {
      await compareTickers('   ');
    } catch {
      blankRejected = true;
    }
    let invalidAddressRejected = false;
    try {
      await fetchHyperliquidClearinghouse('not-an-evm-address');
    } catch {
      invalidAddressRejected = true;
    }
    check(
      '8. input validation guards',
      blankRejected && invalidAddressRejected && isValidEvmAddress(HLP_VAULT) && !isValidEvmAddress('0x123'),
      'blank symbol + invalid EVM address rejected',
    );
  });

  await step('9. analytics helpers (spread, funding extremes, L2 imbalance)', async () => {
    const [compared, fundingRows, book] = await Promise.all([
      compareTickers('BTC', ['hyperliquid', 'binance', 'okx']),
      fetchHyperliquidFunding(undefined, 50),
      fetchHyperliquidL2Book('ETH', 10),
    ]);
    const spread = summariseCrossExchangeSpread(compared);
    const extremes = rankFundingExtremes(fundingRows, { minDayVolumeUsd: 1_000_000, limit: 3 });
    const imbalance = computeOrderBookImbalance(book, 10);
    check(
      '9. analytics helpers on live mainnet data',
      spread.venueCount === 3 &&
        spread.bestBidVenue !== null &&
        spread.crossVenueDispersionBps !== null &&
        extremes.qualifiedCount > 0 &&
        imbalance.levelsUsed > 0 &&
        imbalance.weightedMidPrice !== null,
      `venues=${spread.venueCount} dispersion=${spread.crossVenueDispersionBps}bps qualified=${extremes.qualifiedCount} imb=${imbalance.imbalanceRatio}`,
    );
  });

  console.log(`\n${failures === 0 ? 'All checks passed' : `${failures} check(s) failed`}`);
  process.exit(failures === 0 ? 0 : 1);
}

void main();
