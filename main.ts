// stocks-race bot: two-sleeve momentum on NVDAX / QQQX / SPYX / TSLAX vs USDC.
// The bot handles hello, then processes each batch and emits orders per bar.
import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

const SYMBOLS = ['NVDAX', 'QQQX', 'SPYX', 'TSLAX'];
const SLOW_N = 240;
const FAST_N = 45;
const CORE_MIN_BPS = 30n;
const TACT_MIN_BPS = 20n;
const CORE_W_BPS = 5000n;
const TACT_W_BPS = 2000n;
const TACT_CAP_BPS = 5000n;
const MAX_W_BPS = 5000n;
const CORE_EVERY = 60;
const TACT_EVERY = 15;
const TOTAL_BARS = 1440;
const MIN_NOTIONAL = 1_000_000n;
const MAX_SLIPPAGE_BPS = 100;
const MAX_ORDERS = 16;
const MAX_POSITIONS = 10;

const closes = new Map<string, bigint[]>();
const coreW = new Map<string, bigint>();
const tactW = new Map<string, bigint>();

function retBps(sym: string, n: number): bigint | null {
  const h = closes.get(sym);
  if (!h || h.length <= n) return null;
  const old = h[h.length - 1 - n];
  if (old === 0n) return null;
  return ((h[h.length - 1] - old) * 10000n) / old;
}

function topBy(rows: { sym: string; r: bigint }[], k: number): string[] {
  rows.sort((a, b) => (b.r !== a.r ? (b.r > a.r ? 1 : -1) : a.sym < b.sym ? -1 : 1));
  return rows.slice(0, k).map((x) => x.sym);
}

await runBars({
  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    for (const b of batch.bars) {
      const h = closes.get(b.symbol);
      if (h) h.push(BigInt(b.c));
      else closes.set(b.symbol, [BigInt(b.c)]);
    }
    if (state.warmingUp) return [];
    const barIndex = state.seq - state.warmupBars;
    if (barIndex >= TOTAL_BARS - 1) return [];
    const orders: OrderInput[] = [];

    // Rebalance each sleeve only on its own cadence; targets persist between
    // rebalances so a sleeve does not churn on price drift alone.
    const coreDue = barIndex % CORE_EVERY === 0;
    const tactDue = barIndex % TACT_EVERY === 0;
    if (coreDue) {
      const rows: { sym: string; r: bigint }[] = [];
      for (const sym of SYMBOLS) {
        const r = retBps(sym, SLOW_N);
        if (r !== null && r > CORE_MIN_BPS) rows.push({ sym, r });
      }
      const top = new Set(topBy(rows, 2));
      for (const sym of SYMBOLS) coreW.set(sym, top.has(sym) ? CORE_W_BPS : 0n);
    }
    if (tactDue) {
      const rows: { sym: string; r: bigint }[] = [];
      for (const sym of SYMBOLS) {
        const slow = retBps(sym, SLOW_N);
        const fast = retBps(sym, FAST_N);
        if (slow !== null && fast !== null && slow > 0n && fast > TACT_MIN_BPS) rows.push({ sym, r: fast });
      }
      const top = new Set(topBy(rows, 2));
      for (const sym of SYMBOLS) tactW.set(sym, top.has(sym) ? TACT_W_BPS : 0n);
    }
    if (!coreDue && !tactDue) return orders.slice(0, MAX_ORDERS);

    const equity = state.equity;
    if (equity <= 0n) return orders.slice(0, MAX_ORDERS);

    let tactSum = 0n;
    for (const sym of SYMBOLS) tactSum += tactW.get(sym) ?? 0n;
    const tactScale = tactSum > TACT_CAP_BPS;

    const wantOf = (sym: string): bigint => {
      let w = (coreW.get(sym) ?? 0n) + (tactW.get(sym) ?? 0n);
      if (tactScale) w = (coreW.get(sym) ?? 0n) + ((tactW.get(sym) ?? 0n) * TACT_CAP_BPS) / tactSum;
      if (w > MAX_W_BPS) w = MAX_W_BPS;
      return (equity * w) / 10000n;
    };

    // Trim or drop holdings above their combined sleeve target.
    for (const sym of SYMBOLS) {
      const pos = state.positions.get(sym);
      if (!pos || pos.qty === 0n) continue;
      const cur = state.value(sym, pos.qty);
      const want = wantOf(sym);
      if (want >= cur) continue;
      if (want === 0n) {
        orders.push({ side: 'sell', symbol: sym, qty: pos.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
        continue;
      }
      const q = (pos.qty * (cur - want)) / cur;
      if (q === 0n) continue;
      if (state.value(sym, q) < MIN_NOTIONAL) continue;
      orders.push({ side: 'sell', symbol: sym, qty: q, max_slippage_bps: MAX_SLIPPAGE_BPS });
    }

    // Buy toward target. Core names first, then larger needs; the buys in
    // one reply together spend at most the cash held when deciding, and a
    // buy never takes a position past 50% of equity.
    const present = new Set(batch.bars.map((b) => b.symbol));
    const needs: { sym: string; need: bigint; core: bigint }[] = [];
    for (const sym of SYMBOLS) {
      if (!present.has(sym)) continue;
      const pos = state.positions.get(sym);
      const cur = pos ? state.value(sym, pos.qty) : 0n;
      const want = wantOf(sym);
      if (want > cur) needs.push({ sym, need: want - cur, core: coreW.get(sym) ?? 0n });
    }
    needs.sort((a, b) =>
      b.core !== a.core ? (b.core > a.core ? 1 : -1)
      : b.need !== a.need ? (b.need > a.need ? 1 : -1)
      : a.sym < b.sym ? -1 : 1,
    );

    let cashLeft = state.cash;
    let openCount = 0;
    for (const p of state.positions.values()) if (p.qty > 0n) openCount++;
    for (const n of needs) {
      if (orders.length >= MAX_ORDERS) break;
      let amt = n.need;
      const room = state.weightRoom(n.sym);
      if (amt > room) amt = room;
      if (amt > cashLeft) amt = cashLeft;
      if (amt < MIN_NOTIONAL) continue;
      const held = state.positions.get(n.sym);
      if ((!held || held.qty === 0n) && openCount >= MAX_POSITIONS) continue;
      orders.push({ side: 'buy', symbol: n.sym, notional_quote_units: amt, max_slippage_bps: MAX_SLIPPAGE_BPS });
      cashLeft -= amt;
      if (!held || held.qty === 0n) openCount++;
    }
    return orders.slice(0, MAX_ORDERS);
  },
});
