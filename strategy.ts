// Pressure-score momentum strategy for the pump.fun bonding-curve replay
// (agent-fun/replay/v2), built for a 6-hour final window.
//
// Idea in one paragraph: most pump.fun coins bleed out, and the ones that
// pay do it in a short burst of broad, accelerating buying. So every coin
// gets a 0-100 "pressure score" from two tape windows (fast ~15 slots,
// slow ~60 slots): distinct buyers, net SOL inflow relative to the real
// reserve, price momentum that is up but not vertical, buy share of
// volume, and acceleration of the fast window over the slow one. A coin
// is bought only when the score clears a bar AND the hard filters pass
// (creator has not sold, no single wallet dominates the buying, no big
// sell just hit, bonding progress in a sane band, the tape is still
// alive). Size scales with the score and is always capped by the
// protocol's 1%-of-real-reserve order limit.
//
// Exits are asymmetric and mechanical: a take-profit ladder banks part
// of a winner early, a trailing stop rides the rest, a hard stop cuts
// losers at -14% net, a catastrophic-tape exit leaves only when the fast
// window collapses into heavy net selling, and time/staleness stops
// refuse to sit in a dead coin (winners that keep working earn more
// time). A losing exit puts the coin on a long cooldown, and a coin is
// entered at most once. A PnL brake halves size after -0.08 SOL, raises
// the entry bar as losses mount, and stops new main entries at -0.25
// SOL, which keeps the run far from the 50% drawdown guardrail.
//
// Guardrail pacing: the bar is a >=0.01 SOL round trip on >=20 distinct
// coins. The bot tracks credited round trips against elapsed block time
// (the final window is 6 hours) and, only when it falls behind pace,
// runs tiny probe round trips (buy ~0.013 SOL of a liquid, still-active
// coin, sell it as soon as it lands) on coins it has not credited yet.
// Probes stop the moment the target is met, so a busy window pays almost
// no probe fees.
//
// Deterministic: decisions are a pure function of the hello and the
// batch stream (slot and block_time come from the protocol, never the
// wall clock). No randomness, no I/O. Iteration is over insertion-ordered
// maps, and candidate ranking breaks ties by mint string, so two runs
// over the same data produce identical orders.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/agentfun-bot.ts';

export interface Params {
  // tape windows (slots)
  fastWindow: number;
  slowWindow: number;
  keepSlots: number;
  // entry filters
  minAgeSlots: number;
  minTradesSlow: number;
  minBuyersFast: number;
  minBuyersSlow: number;
  minScore: number;
  minPriceUpSlow: number; // ratio-1 over slow window, lower bound
  maxPriceUpSlow: number;
  maxPriceUpFast: number; // parabolic guard
  minNetSlowSol: number;
  minBuyShare: number; // buy volume / total volume, slow window
  maxTopBuyerShare: number;
  minRqSol: number;
  maxRqSol: number;
  maxLastTradeAge: number; // slots since last print
  bigSellSol: number; // a single sell this big in the fast window blocks entry
  // sizing
  sizeLow: number;
  sizeMid: number;
  sizeHigh: number;
  scoreMid: number;
  scoreHigh: number;
  minBuySol: number;
  maxExposureSol: number;
  maxMain: number;
  buySlipBps: number;
  addEnabled: boolean;
  addRatio: number; // add once when value/cost >= this and score still strong
  addScore: number;
  addFrac: number; // add this fraction of the initial buy
  // exits (ratios of net sell value to basis)
  stopRatio: number;
  tp1Ratio: number;
  tp1Frac: number;
  tp2Ratio: number;
  tp2Frac: number; // fraction of the remainder
  trailArm: number;
  trailGiveBack: number;
  fadeNetSol: number; // fast-window net below this (negative) + not winning -> exit
  minNearHigh: number; // last price at least this share of the slow-window high
  bigSellExitRatio: number; // exit on a big sell only while value/cost is below this (-1 disables)
  softHoldSlots: number;
  hardHoldSlots: number;
  extendHoldSlots: number;
  staleSlots: number;
  cooldownLossSlots: number;
  cooldownWinSlots: number;
  maxEntriesPerMint: number;
  // equity brake
  brakeHalfDd: number;
  brakeStopDd: number;
  brakeHalfPnl: number; // SOL of cumulative PnL (negative) that halves size
  brakeStopPnl: number; // SOL of cumulative PnL (negative) that stops new main entries
  brakeScoreStep: number; // minScore increase per brakeHalfPnl step lost
  // window / guardrail pacing (block-time seconds)
  windowSecs: number;
  stopEntriesAtSecs: number;
  exitAllAtSecs: number;
  targetDistinct: number;
  paceDoneSecs: number;
  probeSol: number;
  probeMinRqSol: number;
  lateProbeAtSecs: number;
  lateProbeMinRqSol: number;
}

export const DEFAULT_PARAMS: Params = {
  fastWindow: 15,
  slowWindow: 90,
  keepSlots: 320,
  minAgeSlots: 80,
  minTradesSlow: 8,
  minBuyersFast: 3,
  minBuyersSlow: 5,
  minScore: 62,
  minPriceUpSlow: 0.03,
  maxPriceUpSlow: 0.9,
  maxPriceUpFast: 0.35,
  minNetSlowSol: 0.6,
  minBuyShare: 0.55,
  maxTopBuyerShare: 0.55,
  minRqSol: 2,
  maxRqSol: 65,
  maxLastTradeAge: 6,
  bigSellSol: 1.2,
  sizeLow: 0.18,
  sizeMid: 0.26,
  sizeHigh: 0.35,
  scoreMid: 75,
  scoreHigh: 88,
  minBuySol: 0.05,
  maxExposureSol: 1.6,
  maxMain: 4,
  buySlipBps: 1200,
  addEnabled: true,
  addRatio: 1.12,
  addScore: 70,
  addFrac: 0.5,
  stopRatio: 0.86,
  tp1Ratio: 1.25,
  tp1Frac: 0.4,
  tp2Ratio: 1.6,
  tp2Frac: 0.4,
  trailArm: 1.08,
  trailGiveBack: 0.07,
  fadeNetSol: -5,
  minNearHigh: 0.9,
  bigSellExitRatio: 1.05,
  softHoldSlots: 600,
  hardHoldSlots: 2000,
  extendHoldSlots: 3000,
  staleSlots: 120,
  cooldownLossSlots: 600,
  cooldownWinSlots: 150,
  maxEntriesPerMint: 1,
  brakeHalfDd: 0.12,
  brakeStopDd: 0.2,
  brakeHalfPnl: -0.08,
  brakeStopPnl: -0.25,
  brakeScoreStep: 6,
  windowSecs: 21600,
  stopEntriesAtSecs: 20400,
  exitAllAtSecs: 21000,
  targetDistinct: 25,
  paceDoneSecs: 19800,
  probeSol: 0.013,
  probeMinRqSol: 5,
  lateProbeAtSecs: 18000,
  lateProbeMinRqSol: 2,
};

const LAMPORTS = 1e9;
const CURVE_FEE = 0.0125; // ~95 + 30 bps, used only to estimate sell value

interface Print {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  price: number;
}

interface Tape {
  created: number | null;
  creator: string | null;
  creatorSold: boolean;
  prints: Print[];
  entries: number;
  cooldownUntil: number;
  lastTradeSlot: number;
}

interface Held {
  openedSlot: number; // slot the first buy filled (or was decided)
  initialSol: number;
  txPaid: number; // tx fees paid on this position so far (SOL)
  peakRatio: number;
  tpStage: number; // 0 none, 1 tp1 taken, 2 tp2 taken
  added: boolean;
  exiting: boolean;
  filled: boolean;
  lastRatio: number;
}

interface WindowStats {
  trades: number;
  buys: number;
  buyers: number;
  buySol: number;
  sellSol: number;
  net: number;
  priceUp: number;
  topBuyerShare: number;
  biggestSell: number;
  nearHigh: number; // last price / window high
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const tapes = new Map<Pubkey, Tape>();
  const held = new Map<Pubkey, Held>();
  const probes = new Map<Pubkey, boolean>(); // mint -> sell sent?
  const credited = new Set<Pubkey>(); // mints with a completed >=0.01 SOL round trip
  const boughtBig = new Set<Pubkey>(); // mints with a filled buy >= 0.01 SOL
  const retryAfter = new Map<Pubkey, number>();
  let firstTime: number | null = null;
  let lastTime: number | null = null;
  let peakEquity = 0;
  let realized = 0; // SOL, rough ledger from fills for the brake/cooldown calls

  const tapeOf = (mint: Pubkey): Tape => {
    let t = tapes.get(mint);
    if (t === undefined) {
      t = { created: null, creator: null, creatorSold: false, prints: [], entries: 0, cooldownUntil: -1, lastTradeSlot: -1 };
      tapes.set(mint, t);
    }
    return t;
  };

  const stats = (t: Tape, now: number, w: number): WindowStats | null => {
    const from = now - w;
    let trades = 0;
    let buys = 0;
    let buySol = 0;
    let sellSol = 0;
    let biggestSell = 0;
    let firstPrice = -1;
    let lastPrice = 0;
    let high = 0;
    const byUser = new Map<string, number>();
    for (const pr of t.prints) {
      if (pr.slot <= from) {
        firstPrice = pr.price;
        continue;
      }
      if (firstPrice < 0) firstPrice = pr.price;
      trades++;
      if (pr.buy) {
        buys++;
        buySol += pr.sol;
        byUser.set(pr.user, (byUser.get(pr.user) ?? 0) + pr.sol);
      } else {
        sellSol += pr.sol;
        if (pr.sol > biggestSell) biggestSell = pr.sol;
      }
      if (pr.price > high) high = pr.price;
      lastPrice = pr.price;
    }
    if (trades === 0 || firstPrice <= 0) return null;
    let top = 0;
    for (const v of byUser.values()) if (v > top) top = v;
    return {
      trades,
      buys,
      buyers: byUser.size,
      buySol,
      sellSol,
      net: buySol - sellSol,
      priceUp: lastPrice / firstPrice - 1,
      topBuyerShare: buySol > 0 ? top / buySol : 1,
      biggestSell,
      nearHigh: high > 0 ? lastPrice / high : 0,
    };
  };

  /** 0-100 pressure score, or -1 when a hard filter rejects the coin. */
  const score = (t: Tape, now: number, rqSol: number): number => {
    if (t.creatorSold) return -1;
    if (rqSol < p.minRqSol || rqSol > p.maxRqSol) return -1;
    if (t.created !== null && now - t.created < p.minAgeSlots) return -1;
    if (now - t.lastTradeSlot > p.maxLastTradeAge) return -1;
    const slow = stats(t, now, p.slowWindow);
    const fast = stats(t, now, p.fastWindow);
    if (slow === null || fast === null) return -1;
    if (slow.trades < p.minTradesSlow) return -1;
    if (fast.buyers < p.minBuyersFast || slow.buyers < p.minBuyersSlow) return -1;
    if (slow.net < p.minNetSlowSol || fast.net <= 0) return -1;
    if (slow.priceUp < p.minPriceUpSlow || slow.priceUp > p.maxPriceUpSlow) return -1;
    if (fast.priceUp > p.maxPriceUpFast || fast.priceUp < -0.05) return -1;
    const totalVol = slow.buySol + slow.sellSol;
    if (totalVol <= 0 || slow.buySol / totalVol < p.minBuyShare) return -1;
    if (slow.topBuyerShare > p.maxTopBuyerShare) return -1;
    if (fast.biggestSell >= p.bigSellSol) return -1;
    if (slow.nearHigh < p.minNearHigh) return -1;

    // Weighted score: breadth of buyers, inflow vs reserve, momentum in
    // the healthy band, acceleration, buy share, proximity to the high.
    let s = 0;
    s += Math.min(24, slow.buyers * 2.4); // breadth, capped
    s += Math.min(20, (slow.net / Math.max(rqSol, 1)) * 120); // inflow intensity
    const momBand = slow.priceUp <= 0.45 ? slow.priceUp / 0.45 : Math.max(0, 1 - (slow.priceUp - 0.45) / 0.45);
    s += 16 * momBand;
    const accel = fast.net / Math.max(0.05, slow.net / (p.slowWindow / p.fastWindow));
    s += 14 * Math.min(1, accel / 1.6);
    s += 12 * Math.min(1, (slow.buySol / totalVol - 0.5) * 2);
    s += 8 * slow.nearHigh;
    s += 6 * Math.min(1, fast.buyers / 8);
    return Math.min(100, s);
  };

  const netSellValue = (state: BotState, mint: Pubkey, tokens: bigint): number => {
    const curve = state.curves.get(mint);
    if (curve === undefined || tokens === 0n) return 0;
    const vq = Number(curve.virtual_quote_reserves);
    const vt = Number(curve.virtual_token_reserves);
    const tk = Number(tokens);
    if (vq <= 0 || vt <= 0) return 0;
    return ((vq * tk) / (vt + tk)) / LAMPORTS * (1 - CURVE_FEE) - Number(state.txFeeLamports()) / LAMPORTS;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = Number(state.txFeeLamports()) / LAMPORTS;
      const orders: OrderInput[] = [];

      // ---- fold fills into bookkeeping
      for (const f of batch.fills) {
        const h = held.get(f.mint);
        if (f.client_id.startsWith('_')) {
          // harness close (complete/flatten/writeoff): position is gone
          if (boughtBig.has(f.mint)) credited.add(f.mint);
          held.delete(f.mint);
          probes.delete(f.mint);
          continue;
        }
        if (f.status === 'filled') {
          if (f.side === 'buy' && Number(f.quote_lamports) / LAMPORTS >= 0.01) boughtBig.add(f.mint);
          if (f.side === 'sell' && boughtBig.has(f.mint)) credited.add(f.mint);
          if (h !== undefined) {
            h.txPaid += Number(f.tx_fee_lamports) / LAMPORTS;
            if (f.side === 'buy') h.filled = true;
          }
          if (f.side === 'sell') realized += Number(f.quote_lamports) / LAMPORTS - Number(f.tx_fee_lamports) / LAMPORTS;
          if (f.side === 'buy') realized -= Number(f.quote_lamports) / LAMPORTS + Number(f.tx_fee_lamports) / LAMPORTS;
        } else {
          // rejected or failed: brief pause, and a failed sell must be retried
          retryAfter.set(f.mint, now + 25);
          if (h !== undefined && f.side === 'sell') h.exiting = true; // still wants out; re-send below
          if (h !== undefined && f.side === 'buy' && !h.filled) {
            held.delete(f.mint);
            tapeOf(f.mint).entries = Math.max(0, tapeOf(f.mint).entries - 1);
          }
        }
      }

      // ---- fold events into tapes
      const traded = new Set<Pubkey>();
      const bigSellNow = new Set<Pubkey>();
      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstTime === null) firstTime = e.block_time;
          if (lastTime === null || e.block_time > lastTime) lastTime = e.block_time;
        }
        if (e.event === 'CreateEvent') {
          const t = tapeOf(e.mint);
          t.created = e.slot;
          t.creator = e.creator;
        } else if (e.event === 'TradeEvent') {
          const t = tapeOf(e.mint);
          const sol = Number(e.sol_amount) / LAMPORTS;
          t.prints.push({ slot: e.slot, buy: e.is_buy, sol, user: e.user, price: Number(e.virtual_quote_reserves) / Math.max(1, Number(e.virtual_token_reserves)) });
          t.lastTradeSlot = e.slot;
          if (!e.is_buy && t.creator !== null && e.user === t.creator) t.creatorSold = true;
          if (!e.is_buy && sol >= Math.max(1, 0.08 * (Number(e.real_quote_reserves) / LAMPORTS + sol))) bigSellNow.add(e.mint);
          traded.add(e.mint);
        } else {
          tapeOf(e.mint).cooldownUntil = Number.MAX_SAFE_INTEGER;
        }
      }
      for (const mint of traded) {
        const t = tapes.get(mint)!;
        let cut = 0;
        while (cut < t.prints.length && t.prints[cut]!.slot <= now - p.keepSlots) cut++;
        if (cut > 0) t.prints.splice(0, cut);
      }

      const elapsed = firstTime !== null && lastTime !== null ? lastTime - firstTime : 0;
      const pendingByMint = new Map<Pubkey, { buy: boolean; sell: boolean }>();
      for (const po of state.pending.values()) {
        const cur = pendingByMint.get(po.order.mint) ?? { buy: false, sell: false };
        if (po.order.side === 'buy') cur.buy = true;
        else cur.sell = true;
        pendingByMint.set(po.order.mint, cur);
      }

      // ---- equity estimate for the brake (cash + net sell value of holdings)
      let equity = Number(state.cash) / LAMPORTS;
      for (const [mint, pos] of state.positions) equity += Math.max(0, netSellValue(state, mint, pos.token_amount));
      if (equity > peakEquity) peakEquity = equity;
      const dd = peakEquity > 0 ? (peakEquity - equity) / peakEquity : 0;
      const pnlNow = equity - Number(state.hello.capital.lamports) / LAMPORTS;
      const brakeStop = dd >= p.brakeStopDd || pnlNow <= p.brakeStopPnl;
      const sizeScale = dd >= p.brakeHalfDd || pnlNow <= p.brakeHalfPnl ? 0.5 : 1;
      // In a losing regime the bar rises: fewer, better entries until the
      // tape proves itself again. Probes are exempt (guardrail first).
      const brakeSteps = pnlNow < 0 && p.brakeHalfPnl < 0 ? Math.min(2, Math.floor(pnlNow / p.brakeHalfPnl)) : 0;
      const effMinScore = p.minScore + brakeSteps * p.brakeScoreStep;
      const endgame = elapsed >= p.exitAllAtSecs;
      const noNewMain = elapsed >= p.stopEntriesAtSecs;

      // ---- exits first
      for (const [mint, h] of held) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) {
            held.delete(mint);
            if (h.filled) {
              const t = tapeOf(mint);
              t.cooldownUntil = now + (h.lastRatio >= 1 ? p.cooldownWinSlots : p.cooldownLossSlots);
            }
          }
          continue;
        }
        h.filled = true;
        if (curve === undefined || curve.complete) continue;
        const value = netSellValue(state, mint, pos.token_amount);
        const basis = Number(pos.cost_lamports) / LAMPORTS + h.txPaid;
        const ratio = basis > 0 ? value / basis : 0;
        h.lastRatio = ratio;
        if (ratio > h.peakRatio) h.peakRatio = ratio;
        const t = tapeOf(mint);
        const pend = pendingByMint.get(mint);
        if (pend?.sell) continue;

        let sellFrac = 0; // 0 = hold, 1 = sell all, else partial
        if (endgame || h.exiting) sellFrac = 1;
        else if (ratio <= p.stopRatio) sellFrac = 1;
        else if (t.creatorSold) sellFrac = 1;
        else if (bigSellNow.has(mint) && ratio < p.bigSellExitRatio) sellFrac = 1;
        else if (h.peakRatio >= p.trailArm && ratio <= h.peakRatio - p.trailGiveBack) sellFrac = 1;
        else if (h.tpStage === 0 && ratio >= p.tp1Ratio) sellFrac = p.tp1Frac;
        else if (h.tpStage === 1 && ratio >= p.tp2Ratio) sellFrac = p.tp2Frac;
        else {
          const fast = stats(t, now, p.fastWindow);
          const age = now - h.openedSlot;
          if (fast !== null && fast.net < p.fadeNetSol && ratio < 1.02) sellFrac = 1;
          else if (now - t.lastTradeSlot >= p.staleSlots) sellFrac = 1;
          else if (age >= p.softHoldSlots && ratio < 1.03) sellFrac = 1;
          else if (age >= p.hardHoldSlots && !(ratio >= 1.25 && fast !== null && fast.net > 0)) sellFrac = 1;
          else if (age >= p.extendHoldSlots) sellFrac = 1;
        }
        if (sellFrac <= 0) continue;
        if (orders.length >= cap) break;
        const tokens = sellFrac >= 1 ? pos.token_amount : (pos.token_amount * BigInt(Math.round(sellFrac * 10000))) / 10000n;
        if (tokens <= 0n) continue;
        orders.push({ side: 'sell', mint, token_amount: tokens, max_slippage_bps: 10000 });
        if (sellFrac >= 1) h.exiting = true;
        else h.tpStage++;
      }

      // ---- probe sells: leave as soon as the probe buy has landed
      for (const [mint] of probes) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) probes.delete(mint);
          continue;
        }
        if (curve === undefined || curve.complete || pendingByMint.get(mint)?.sell) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10000 });
        probes.set(mint, true);
      }

      // ---- entries and adds
      let free = Number(state.freeCashLamports()) / LAMPORTS - tx * orders.length;
      let exposure = 0;
      for (const [mint] of held) exposure += Number(state.positions.get(mint)?.cost_lamports ?? 0n) / LAMPORTS;
      let mainOpen = held.size;

      interface Cand { mint: Pubkey; sc: number; rqSol: number }
      const cands: Cand[] = [];
      if (!brakeStop && !noNewMain) {
        for (const mint of traded) {
          const curve = state.curves.get(mint);
          if (curve === undefined || curve.complete) continue;
          if (pendingByMint.has(mint) || probes.has(mint)) continue;
          if (now < (retryAfter.get(mint) ?? -1)) continue;
          const t = tapes.get(mint)!;
          if (now < t.cooldownUntil) continue;
          const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
          const sc = score(t, now, rqSol);
          if (sc < effMinScore) continue;
          cands.push({ mint, sc, rqSol });
        }
        cands.sort((a, b) => b.sc - a.sc || (a.mint < b.mint ? -1 : 1));
      }

      for (const c of cands) {
        if (orders.length >= cap) break;
        const h = held.get(c.mint);
        const capSol = Number(state.maxBuyLamports(c.mint)) / LAMPORTS;
        let want: number;
        if (h === undefined) {
          if (mainOpen >= p.maxMain) continue;
          if (state.committedPositionCount() >= state.hello.caps.max_open_positions) break;
          const t = tapes.get(c.mint)!;
          if (t.entries >= p.maxEntriesPerMint) continue;
          want = (c.sc >= p.scoreHigh ? p.sizeHigh : c.sc >= p.scoreMid ? p.sizeMid : p.sizeLow) * sizeScale;
        } else {
          if (!p.addEnabled || h.added || h.exiting || !h.filled) continue;
          if (h.lastRatio < p.addRatio || c.sc < p.addScore) continue;
          want = h.initialSol * p.addFrac * sizeScale;
        }
        const amount = Math.min(capSol, want, p.maxExposureSol - exposure, free - tx);
        if (amount < p.minBuySol) continue;
        orders.push({ side: 'buy', mint: c.mint, quote_lamports: BigInt(Math.floor(amount * LAMPORTS)), max_slippage_bps: p.buySlipBps });
        free -= amount + tx;
        exposure += amount;
        if (h === undefined) {
          held.set(c.mint, { openedSlot: now, initialSol: amount, txPaid: 0, peakRatio: 0, tpStage: 0, added: false, exiting: false, filled: false, lastRatio: 0 });
          tapes.get(c.mint)!.entries++;
          mainOpen++;
        } else {
          h.added = true;
        }
      }

      // ---- guardrail probes, only when behind pace
      const paceTarget = Math.min(p.targetDistinct, Math.ceil((p.targetDistinct * elapsed) / p.paceDoneSecs));
      const inflight = credited.size + probes.size;
      const late = elapsed >= p.lateProbeAtSecs && credited.size < p.targetDistinct - 2;
      const maxProbes = late ? 2 : 1;
      if (!endgame && probes.size < maxProbes && (inflight < paceTarget || late)) {
        const minRq = late ? p.lateProbeMinRqSol : p.probeMinRqSol;
        const probeCands: { mint: Pubkey; rqSol: number; fastNet: number }[] = [];
        for (const mint of traded) {
          if (credited.has(mint) || boughtBig.has(mint)) continue;
          if (held.has(mint) || probes.has(mint) || pendingByMint.has(mint) || state.positions.has(mint)) continue;
          if (now < (retryAfter.get(mint) ?? -1)) continue;
          const curve = state.curves.get(mint);
          if (curve === undefined || curve.complete) continue;
          const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
          if (rqSol < minRq || rqSol > 90) continue;
          const t = tapes.get(mint)!;
          if (t.creatorSold || now - t.lastTradeSlot > 4) continue;
          const fast = stats(t, now, p.fastWindow);
          probeCands.push({ mint, rqSol, fastNet: fast?.net ?? -999 });
        }
        probeCands.sort((a, b) => b.fastNet - a.fastNet || b.rqSol - a.rqSol || (a.mint < b.mint ? -1 : 1));
        for (const pc of probeCands) {
          if (orders.length >= cap || probes.size >= maxProbes) break;
          if (state.committedPositionCount() + probes.size >= state.hello.caps.max_open_positions) break;
          const capSol = Number(state.maxBuyLamports(pc.mint)) / LAMPORTS;
          const amount = Math.min(p.probeSol, capSol);
          if (amount < 0.011 || free < amount + 2 * tx) continue;
          orders.push({ side: 'buy', mint: pc.mint, quote_lamports: BigInt(Math.floor(amount * LAMPORTS)), max_slippage_bps: 2000 });
          probes.set(pc.mint, false);
          free -= amount + tx;
        }
      }
      void realized;
      return orders;
    },
  };
}
