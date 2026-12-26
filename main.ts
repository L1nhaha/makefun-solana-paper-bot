// Tidegate: a deterministic hourly-bar paper-trading bot.
//
// Idea: over a 72-hour window, beating equal-weight buy-and-hold is mostly
// about exposure timing, not stock picking. So this bot reads the whole tape
// every few bars, decides how much of the account should be invested at all
// (the "tide gate"), and only then tilts that exposure toward the symbols
// with the strongest volatility-penalised momentum. When breadth collapses
// it sits mostly in cash; when the tape rises broadly it is nearly fully
// invested. A wide deadband and a slow rebalance clock keep churn (and the
// 10bps fee plus slippage on every fill) from eating the edge.
//
// Decisions depend only on bar closes and account state: no clock, no
// randomness, no network, so two runs produce byte-identical action logs.

import { runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

const REBALANCE_EVERY = 8; // bars between regime checks
const FIRST_CHECK = 12; // bars of history before the first regime check
const TOP_N = 3; // most symbols held at once
const DEADBAND = 0.04; // ignore weight drifts under 4% of equity
const STOP_DRAWDOWN = 0.08; // disaster stop from the peak close since entry
const PROBE_FRACTION = 0.35; // initial equal-weight probe before any history
const MAX_SLIPPAGE_BPS = 1500;

interface Track {
  closes: number[];
  ema: number;
  peak: number; // highest close while a position is open, 0 when flat
}

const tracks = new Map<string, Track>();
let probed = false;
let pendingBuys: Map<string, number> | null = null; // target weights deferred one bar

function trackOf(symbol: string): Track {
  let t = tracks.get(symbol);
  if (t === undefined) {
    t = { closes: [], ema: 0, peak: 0 };
    tracks.set(symbol, t);
  }
  return t;
}

function ret(t: Track, bars: number): number | null {
  const n = t.closes.length;
  if (n <= bars) return null;
  const then = t.closes[n - 1 - bars]!;
  return then > 0 ? t.closes[n - 1]! / then - 1 : null;
}

function hourlyVol(t: Track): number {
  const c = t.closes;
  const from = Math.max(1, c.length - 24);
  let mean = 0;
  let count = 0;
  for (let i = from; i < c.length; i++) {
    if (c[i - 1]! > 0) {
      mean += Math.log(c[i]! / c[i - 1]!);
      count++;
    }
  }
  if (count < 4) return 0.02;
  mean /= count;
  let sq = 0;
  for (let i = from; i < c.length; i++) {
    if (c[i - 1]! > 0) sq += (Math.log(c[i]! / c[i - 1]!) - mean) ** 2;
  }
  return Math.sqrt(sq / count);
}

/** Volatility-penalised blend of 6h/12h/24h momentum; null without history. */
function score(t: Track): number | null {
  const r6 = ret(t, 6);
  const r12 = ret(t, 12);
  if (r6 === null || r12 === null) return null;
  const r24 = ret(t, 24) ?? r12;
  const blend = 0.5 * r6 + 0.3 * r12 + 0.2 * r24;
  return blend / (1 + 30 * hourlyVol(t));
}

function median(xs: number[]): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/** Gross exposure target from market breadth and the median 12h return. */
function exposureTarget(state: BarsState): number {
  let above = 0;
  let seen = 0;
  const r12s: number[] = [];
  for (const { symbol } of state.hello.symbols) {
    const t = trackOf(symbol);
    const last = t.closes[t.closes.length - 1];
    if (last === undefined) continue;
    seen++;
    if (last > t.ema) above++;
    const r = ret(t, 12);
    if (r !== null) r12s.push(r);
  }
  if (seen === 0) return 0;
  const breadth = above / seen;
  const med = median(r12s);
  if (breadth >= 0.57 && med > -0.01) return 0.95;
  if (breadth >= 0.43 && med > -0.04) return 0.55;
  if (breadth >= 0.29) return 0.25;
  return 0;
}

/** Target weights (fraction of equity) for the next rebalance. */
function targetWeights(state: BarsState): Map<string, number> {
  const gross = exposureTarget(state);
  const scored: { symbol: string; s: number }[] = [];
  for (const { symbol } of state.hello.symbols) {
    const t = trackOf(symbol);
    const s = score(t);
    const last = t.closes[t.closes.length - 1];
    if (s === null || last === undefined) continue;
    // Only hold names with genuinely positive momentum above trend.
    if (s > 0 && last > t.ema) scored.push({ symbol, s });
  }
  scored.sort((a, b) => b.s - a.s || (a.symbol < b.symbol ? -1 : 1));
  const picked = scored.slice(0, TOP_N);
  const weights = new Map<string, number>();
  if (picked.length === 0 || gross <= 0) return weights;
  // Score-proportional split, water-filled under the per-symbol weight cap.
  const cap = state.hello.caps.max_weight_bps / 10000 - 0.01;
  let remaining = gross;
  let pool = picked.map((p) => ({ symbol: p.symbol, w: Math.max(p.s, 0) + 0.01 }));
  while (pool.length > 0 && remaining > 0.0001) {
    const totalW = pool.reduce((a, p) => a + p.w, 0);
    const next: typeof pool = [];
    let spent = 0;
    for (const p of pool) {
      const want = (remaining * p.w) / totalW;
      const room = cap - (weights.get(p.symbol) ?? 0);
      const give = Math.min(want, room);
      weights.set(p.symbol, (weights.get(p.symbol) ?? 0) + give);
      spent += give;
      if (want > room + 0.0001) {
        // capped out; its leftover is redistributed in the next pass
      } else if (give < want) {
        next.push(p);
      }
    }
    if (spent <= 0.0001) break;
    remaining -= spent;
    pool = pool.filter((p) => (weights.get(p.symbol) ?? 0) < cap - 0.0001);
    if (next.length === 0 && pool.length === 0) break;
    if (spent >= remaining + spent - 0.0001) break;
  }
  return weights;
}

function currentWeight(state: BarsState, symbol: string): number {
  const pos = state.positions.get(symbol);
  if (pos === undefined || state.equity === 0n) return 0;
  return Number(state.value(symbol, pos.qty)) / Number(state.equity);
}

function buyOrders(state: BarsState, weights: Map<string, number>): OrderInput[] {
  const orders: OrderInput[] = [];
  const minNotional = BigInt(state.hello.fees.min_notional_quote_units);
  let cashLeft = (state.cash * 995n) / 1000n;
  const entries = [...weights.entries()].sort((a, b) => b[1] - a[1]);
  for (const [symbol, w] of entries) {
    const deficit = w - currentWeight(state, symbol);
    if (deficit <= DEADBAND) continue;
    let amount = BigInt(Math.floor(deficit * Number(state.equity)));
    const room = state.weightRoom(symbol);
    if (amount > room) amount = room;
    if (amount > cashLeft) amount = cashLeft;
    if (amount < minNotional) continue;
    orders.push({ side: 'buy', symbol, notional_quote_units: amount, max_slippage_bps: MAX_SLIPPAGE_BPS });
    cashLeft -= amount;
  }
  return orders;
}

function sellOrders(state: BarsState, weights: Map<string, number>): OrderInput[] {
  const orders: OrderInput[] = [];
  for (const [symbol, pos] of state.positions) {
    const excess = currentWeight(state, symbol) - (weights.get(symbol) ?? 0);
    if (excess <= DEADBAND) continue;
    const held = currentWeight(state, symbol);
    const fraction = held > 0 ? Math.min(1, excess / held) : 1;
    const qty = fraction >= 0.999 ? pos.qty : BigInt(Math.floor(Number(pos.qty) * fraction));
    if (qty <= 0n) continue;
    orders.push({ side: 'sell', symbol, qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
  }
  return orders;
}

await runBars({
  onBatch(state, batch) {
    // Fold this bar into every symbol's history first.
    for (const { symbol } of state.hello.symbols) {
      const t = trackOf(symbol);
      const close = state.close(symbol);
      if (close === null) continue;
      const price = Number(close);
      t.closes.push(price);
      t.ema = t.ema === 0 ? price : t.ema + (2 / 13) * (price - t.ema);
      if (state.positions.has(symbol)) {
        t.peak = Math.max(t.peak, price);
      } else {
        t.peak = 0;
      }
    }
    if (state.warmingUp) return [];

    // Buys deferred from last bar's sells: proceeds have now landed.
    if (pendingBuys !== null) {
      const weights = pendingBuys;
      pendingBuys = null;
      return buyOrders(state, weights);
    }

    // Initial probe: participate before any history exists, sized so a
    // first-day dump cannot do real damage.
    if (!probed) {
      probed = true;
      const symbols = state.hello.symbols.map((s) => s.symbol).filter((s) => state.close(s) !== null);
      if (symbols.length === 0 || state.positions.size > 0) return [];
      const each = BigInt(Math.floor((PROBE_FRACTION * Number(state.equity)) / symbols.length));
      const minNotional = BigInt(state.hello.fees.min_notional_quote_units);
      if (each < minNotional) return [];
      return symbols.map((symbol) => ({
        side: 'buy' as const,
        symbol,
        notional_quote_units: each,
        max_slippage_bps: MAX_SLIPPAGE_BPS,
      }));
    }

    const seq = batch.seq - state.warmupBars;
    const isCheck = seq >= FIRST_CHECK && (seq - FIRST_CHECK) % REBALANCE_EVERY === 0;
    if (!isCheck) {
      // Between checks only the disaster stop can force an exit.
      const stops: OrderInput[] = [];
      for (const [symbol, pos] of state.positions) {
        const t = trackOf(symbol);
        const last = t.closes[t.closes.length - 1];
        if (last !== undefined && t.peak > 0 && last < t.peak * (1 - STOP_DRAWDOWN)) {
          stops.push({ side: 'sell', symbol, qty: pos.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
          t.peak = 0;
        }
      }
      return stops;
    }

    const weights = targetWeights(state);
    const sells = sellOrders(state, weights);
    if (sells.length > 0) {
      pendingBuys = weights;
      return sells;
    }
    return buyOrders(state, weights);
  },
});
