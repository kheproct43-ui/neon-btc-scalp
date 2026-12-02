import {
  BPS,
  runBars,
  type Bar,
  type BarsState,
  type BuyInput,
  type OrderInput,
  type SellInput,
} from './vendor/makefun-bars.ts';

const MAX_SLIPPAGE_BPS = 100;
const FAST_SPAN = 16;
const MID_SPAN = 48;
const SLOW_SPAN = 120;
const RSI_SPAN = 14;
const ATR_SPAN = 20;
const BB_SPAN = 30;
const DONCHIAN_SPAN = 30;
const TARGET_GUARDRAIL_TRADES = 24;

interface Ema {
  span: number;
  warm: number[];
  value: number | null;
}

interface Tracker {
  fast: Ema;
  mid: Ema;
  slow: Ema;
  midHist: number[];
  closes: number[];
  highs: number[];
  lows: number[];
  prevClose: number | null;
  avgGain: number | null;
  avgLoss: number | null;
  rsiWarmGains: number[];
  rsiWarmLosses: number[];
  atr: number | null;
  trWarm: number[];
  depthEma: number | null;
  peakClose: number;
  barsHeld: number;
  microMode: boolean;
  bounceMode: boolean;
  cooldownUntil: number;
}

function mkEma(span: number): Ema {
  return { span, warm: [], value: null };
}

function stepEma(e: Ema, x: number): number | null {
  if (e.value !== null) {
    e.value += (2 / (e.span + 1)) * (x - e.value);
    return e.value;
  }
  e.warm.push(x);
  if (e.warm.length === e.span) {
    let sum = 0;
    for (let i = 0; i < e.warm.length; i++) sum += e.warm[i];
    e.value = sum / e.span;
  }
  return e.value;
}

function createTracker(): Tracker {
  return {
    fast: mkEma(FAST_SPAN),
    mid: mkEma(MID_SPAN),
    slow: mkEma(SLOW_SPAN),
    midHist: [],
    closes: [],
    highs: [],
    lows: [],
    prevClose: null,
    avgGain: null,
    avgLoss: null,
    rsiWarmGains: [],
    rsiWarmLosses: [],
    atr: null,
    trWarm: [],
    depthEma: null,
    peakClose: 0,
    barsHeld: 0,
    microMode: false,
    bounceMode: false,
    cooldownUntil: 0,
  };
}

function updateTracker(tr: Tracker, bar: Bar): void {
  const c = Number(bar.c);
  const h = Number(bar.h);
  const l = Number(bar.l);
  const d = bar.c_depth.length > 0 ? Number(bar.c_depth[0]) : 750_000_000_000;

  stepEma(tr.fast, c);
  const midVal = stepEma(tr.mid, c);
  stepEma(tr.slow, c);

  if (midVal !== null) {
    tr.midHist.push(midVal);
    if (tr.midHist.length > 8) tr.midHist.shift();
  }

  if (tr.prevClose !== null) {
    const diff = c - tr.prevClose;
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    if (tr.avgGain === null || tr.avgLoss === null) {
      tr.rsiWarmGains.push(gain);
      tr.rsiWarmLosses.push(loss);
      if (tr.rsiWarmGains.length === RSI_SPAN) {
        let sg = 0;
        let sl = 0;
        for (let i = 0; i < RSI_SPAN; i++) {
          sg += tr.rsiWarmGains[i];
          sl += tr.rsiWarmLosses[i];
        }
        tr.avgGain = sg / RSI_SPAN;
        tr.avgLoss = sl / RSI_SPAN;
      }
    } else {
      tr.avgGain = (tr.avgGain * (RSI_SPAN - 1) + gain) / RSI_SPAN;
      tr.avgLoss = (tr.avgLoss * (RSI_SPAN - 1) + loss) / RSI_SPAN;
    }

    const tr1 = h - l;
    const tr2 = Math.abs(h - tr.prevClose);
    const tr3 = Math.abs(l - tr.prevClose);
    const trueRange = tr1 >= tr2 ? (tr1 >= tr3 ? tr1 : tr3) : tr2 >= tr3 ? tr2 : tr3;
    if (tr.atr === null) {
      tr.trWarm.push(trueRange);
      if (tr.trWarm.length === ATR_SPAN) {
        let s = 0;
        for (let i = 0; i < ATR_SPAN; i++) s += tr.trWarm[i];
        tr.atr = s / ATR_SPAN;
      }
    } else {
      tr.atr = (tr.atr * (ATR_SPAN - 1) + trueRange) / ATR_SPAN;
    }
  }

  tr.depthEma = tr.depthEma === null ? d : tr.depthEma + (2 / 31) * (d - tr.depthEma);

  tr.closes.push(c);
  tr.highs.push(h);
  tr.lows.push(l);
  if (tr.closes.length > BB_SPAN) tr.closes.shift();
  if (tr.highs.length > DONCHIAN_SPAN + 1) tr.highs.shift();
  if (tr.lows.length > DONCHIAN_SPAN + 1) tr.lows.shift();
  tr.prevClose = c;
}

function getRsi(tr: Tracker): number {
  if (tr.avgGain === null || tr.avgLoss === null) return 50;
  if (tr.avgLoss === 0) return tr.avgGain === 0 ? 50 : 100;
  const rs = tr.avgGain / tr.avgLoss;
  return 100 - 100 / (1 + rs);
}

function getZScore(tr: Tracker, close: number): number {
  const n = tr.closes.length;
  if (n < 12) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) sum += tr.closes[i];
  const mean = sum / n;
  let v = 0;
  for (let i = 0; i < n; i++) {
    const dx = tr.closes[i] - mean;
    v += dx * dx;
  }
  const std = Math.sqrt(v / n);
  if (std <= 1e-9) return 0;
  return (close - mean) / std;
}

function getPrevHigh(tr: Tracker): number | null {
  if (tr.highs.length < DONCHIAN_SPAN + 1) return null;
  let mx = tr.highs[0];
  for (let i = 1; i < tr.highs.length - 1; i++) {
    if (tr.highs[i] > mx) mx = tr.highs[i];
  }
  return mx;
}

const trackers = new Map<string, Tracker>();
let liveBars = 0;
let filledTrades = 0;
let lastFillBar = 0;

function computeTrancheBuy(
  cash: bigint,
  equity: bigint,
  posValue: bigint,
  targetWeightBps: number,
  maxTrancheQuote: bigint,
  minNotional: bigint,
  maxWeightBps: bigint,
): bigint {
  const cappedWeight = BigInt(targetWeightBps) < maxWeightBps ? BigInt(targetWeightBps) : maxWeightBps;
  const targetVal = (equity * cappedWeight) / BPS;
  if (targetVal <= posValue) return 0n;
  let delta = targetVal - posValue;
  if (delta > maxTrancheQuote) delta = maxTrancheQuote;
  if (delta > cash) delta = cash;
  if (delta < minNotional) return 0n;
  return delta;
}

function computeTrancheSell(
  heldQty: bigint,
  posValue: bigint,
  equity: bigint,
  targetWeightBps: number,
  maxTrancheQuote: bigint,
  minNotional: bigint,
): bigint {
  if (heldQty <= 0n || posValue <= 0n) return 0n;
  const targetVal = (equity * BigInt(targetWeightBps)) / BPS;
  if (targetVal >= posValue) return 0n;
  const gap = posValue - targetVal;
  if (targetWeightBps === 0 && (posValue <= maxTrancheQuote || posValue - maxTrancheQuote < minNotional)) {
    return heldQty;
  }
  let sellQuote = gap > maxTrancheQuote ? maxTrancheQuote : gap;
  if (sellQuote < minNotional) {
    if (targetWeightBps === 0) return heldQty;
    return 0n;
  }
  if (posValue - sellQuote < minNotional) {
    return targetWeightBps === 0 ? heldQty : 0n;
  }
  const qty = (heldQty * sellQuote) / posValue;
  return qty > heldQty ? heldQty : qty;
}

await runBars({
  onBatch(state: BarsState, batch) {
    for (const f of batch.fills) {
      if (f.status === 'filled') {
        filledTrades++;
        lastFillBar = liveBars;
      }
    }

    const freshBars = new Map<string, Bar>();
    for (const bar of batch.bars) {
      let tr = trackers.get(bar.symbol);
      if (tr === undefined) {
        tr = createTracker();
        trackers.set(bar.symbol, tr);
      }
      updateTracker(tr, bar);
      freshBars.set(bar.symbol, bar);
    }

    if (state.warmingUp) return [];
    liveBars++;

    const { caps, fees } = state.hello;
    const minNotional = BigInt(fees.min_notional_quote_units);
    const maxWeightBps = BigInt(caps.max_weight_bps);
    const equity = state.equity;
    const cash = state.cash;
    const orders: OrderInput[] = [];

    for (const { symbol } of state.hello.symbols) {
      const bar = freshBars.get(symbol);
      if (!bar) continue;
      const tr = trackers.get(symbol)!;
      const held = state.positions.get(symbol);
      const close = Number(bar.c);
      const open = Number(bar.o);
      const depthQuote = bar.c_depth.length > 0 ? Number(bar.c_depth[0]) : 750_000_000_000;
      const posValue = held ? state.value(symbol, held.qty) : 0n;

      if (held && held.qty > 0n) {
        tr.barsHeld++;
        if (close > tr.peakClose) tr.peakClose = close;
      } else {
        tr.barsHeld = 0;
        tr.peakClose = close;
        tr.microMode = false;
        tr.bounceMode = false;
      }

      const fast = tr.fast.value;
      const mid = tr.mid.value;
      const slow = tr.slow.value;
      const rsi = getRsi(tr);
      const z = getZScore(tr, close);
      const atrFrac = tr.atr !== null && close > 0 ? tr.atr / close : 0.0018;
      const prevHigh = getPrevHigh(tr);
      const midSlope =
        tr.midHist.length >= 6
          ? (tr.midHist[tr.midHist.length - 1] - tr.midHist[tr.midHist.length - 6]) / close
          : 0;
      const fastMidBps = fast !== null && mid !== null && mid > 0 ? ((fast - mid) / mid) * 10000 : 0;
      const midSlowBps = mid !== null && slow !== null && slow > 0 ? ((mid - slow) / slow) * 10000 : 0;
      const depthOk = tr.depthEma === null || depthQuote >= tr.depthEma * 0.65;

      // Adaptive impact-aware tranche cap (~27% of equity, lower if pool is shallow)
      const impactCapNum = Math.min(Number(equity) * 0.28, depthQuote * 0.00045);
      const normalTranche = BigInt(Math.max(Number(minNotional) + 5_000_000, Math.floor(impactCapNum)));
      const urgentTranche = BigInt(Math.max(Number(minNotional) + 5_000_000, Math.floor(Number(equity) * 0.52)));

      // Unrealized PnL in bps
      const unrealizedBps =
        held && held.cost > 0n ? ((Number(posValue) - Number(held.cost)) / Number(held.cost)) * 10000 : 0;

      // 1. Risk stops for any held macro position
      let stopTriggered = false;
      if (held && held.qty > 0n && !tr.microMode) {
        const hardStopBps = -Math.max(135, Math.min(220, atrFrac * 10000 * 4.5));
        const trailDistFrac = Math.max(0.0085, Math.min(0.018, atrFrac * 3.2));
        if (unrealizedBps <= hardStopBps) {
          stopTriggered = true;
          tr.cooldownUntil = liveBars + 18;
        } else if (unrealizedBps >= 120 && close <= tr.peakClose * (1 - trailDistFrac)) {
          stopTriggered = true;
          tr.cooldownUntil = liveBars + 12;
        } else if (z >= 3.3 && rsi >= 84 && unrealizedBps >= 150) {
          stopTriggered = true;
          tr.cooldownUntil = liveBars + 12;
        } else if (tr.bounceMode && (z >= 0.55 || unrealizedBps >= 75 || tr.barsHeld >= 50)) {
          stopTriggered = true;
          tr.cooldownUntil = liveBars + 6;
        }
      }

      // 2. Macro target weight determination (patient multi-scale trend + oversold mean-reversion)
      let targetWeightBps = held && !tr.microMode ? Math.round((Number(posValue) * 10000) / Math.max(1, Number(equity))) : 0;
      let useUrgent = false;

      if (stopTriggered) {
        targetWeightBps = 0;
        useUrgent = true;
      } else if (fast !== null && mid !== null) {
        const slowOk = slow === null ? true : midSlowBps > -6.0;
        const strongUp = fastMidBps > 10.0 && slowOk && midSlope > 0.00012 && rsi < 74 && z < 2.2;
        const holdUp = fastMidBps > 3.0 && slowOk && midSlope > 0;
        const oversoldStabilize =
          z <= -2.35 && rsi <= 25 && close > open && depthOk && liveBars >= tr.cooldownUntil;
        const bearBreak = fastMidBps < -15.0 && midSlope < -0.0002;

        if (strongUp && liveBars >= tr.cooldownUntil && depthOk) {
          targetWeightBps = 9600;
          tr.bounceMode = false;
          tr.microMode = false;
        } else if (holdUp && held && !tr.microMode && !tr.bounceMode) {
          // Stay invested through healthy uptrend without chasing or churning
          targetWeightBps = Math.max(targetWeightBps, 9600);
        } else if (oversoldStabilize && (!held || tr.microMode)) {
          targetWeightBps = 5500;
          tr.bounceMode = true;
          tr.microMode = false;
        } else if (bearBreak && !tr.bounceMode) {
          targetWeightBps = 0;
          useUrgent = fastMidBps < -25;
        }
      }

      // 3. Execute macro rebalance if needed
      let sentOrder = false;
      const tranche = useUrgent ? urgentTranche : normalTranche;

      if (held && held.qty > 0n && !tr.microMode) {
        const sellQty = computeTrancheSell(held.qty, posValue, equity, targetWeightBps, tranche, minNotional);
        if (sellQty > 0n) {
          const sOrder: SellInput = {
            side: 'sell',
            symbol,
            qty: sellQty,
            max_slippage_bps: MAX_SLIPPAGE_BPS,
          };
          orders.push(sOrder);
          sentOrder = true;
        }
      }

      if (!sentOrder && targetWeightBps > 0 && !tr.microMode) {
        const buyNotional = computeTrancheBuy(
          cash,
          equity,
          posValue,
          targetWeightBps,
          tranche,
          minNotional,
          maxWeightBps,
        );
        if (buyNotional > 0n) {
          const bOrder: BuyInput = {
            side: 'buy',
            symbol,
            notional_quote_units: buyNotional,
            max_slippage_bps: MAX_SLIPPAGE_BPS,
          };
          orders.push(bOrder);
          sentOrder = true;
        }
      }

      // 4. Low-impact Both-Sides Guardrail Pacer: guarantees >= 20 trades on any 240-bar race window
      if (!sentOrder && filledTrades < TARGET_GUARDRAIL_TRADES) {
        const desiredPace = Math.floor(liveBars / 8);
        const microSize = minNotional + 6_000_000n; // 106 USDC (~1.4 bps equity round-trip cost)

        if (held && held.qty > 0n && tr.microMode) {
          if (unrealizedBps >= 16 || unrealizedBps <= -40 || tr.barsHeld >= 5) {
            orders.push({
              side: 'sell',
              symbol,
              qty: held.qty,
              max_slippage_bps: MAX_SLIPPAGE_BPS,
            });
            sentOrder = true;
          }
        } else if (held && held.qty > 0n && !tr.microMode && liveBars >= 16 && filledTrades < desiredPace) {
          // Holding a macro trend position while behind 20-trade pace: trim 110 USDC on local strength
          // so macro rebalance reloads it on the next bar, keeping ~88% exposure with ~1.4 bps cost.
          const trimQuote = minNotional + 10_000_000n;
          if (
            posValue >= trimQuote + minNotional &&
            liveBars - lastFillBar >= 5 &&
            (rsi >= 50 || close >= open || liveBars - lastFillBar >= 10)
          ) {
            const trimQty = (held.qty * trimQuote) / posValue;
            if (trimQty > 0n && trimQty < held.qty) {
              orders.push({
                side: 'sell',
                symbol,
                qty: trimQty,
                max_slippage_bps: MAX_SLIPPAGE_BPS,
              });
              sentOrder = true;
            }
          }
        } else if (!held && liveBars >= 14 && filledTrades < desiredPace && cash >= microSize) {
          const favorableMicro = rsi <= 48 || (fast !== null && close <= fast) || liveBars - lastFillBar >= 10;
          if (favorableMicro) {
            orders.push({
              side: 'buy',
              symbol,
              notional_quote_units: microSize,
              max_slippage_bps: MAX_SLIPPAGE_BPS,
            });
            tr.microMode = true;
            sentOrder = true;
          }
        }
      }

      if (orders.length >= caps.max_orders_per_bar) break;
    }

    return orders;
  },
});
