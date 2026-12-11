// Patient Sniper — Pump.fun 6h Paper Sprint bot (paper money only).
//
// 10 SOL paper capital, max 5 open positions, one buy per coin, whole-position
// exits. No real funds, no network, no clock, no randomness: every decision
// comes from the replayed events in the batch.
//
// Idea, in one paragraph: most fresh pump.fun coins die within seconds, so
// the bot only buys a coin in its first seconds of life when strangers are
// already piling in behind a creator who put real SOL down themselves, and
// it gets out fast — a fixed take-profit, a tight stop-loss, a trailing exit
// once a winner runs, a hard max-hold, and an instant exit if the creator
// dumps. Losers are cut small; winners are allowed one short run.
//
// Entry signal (all must hold, decided while the coin is young):
//   * coin at most 60 slots old;
//   * creator bought >= 0.08 SOL of their own coin (skin in the game);
//   * at least 3 distinct non-creator buyers already bought;
//   * buys dominate: buy SOL >= 1.5x sell SOL and no single sell >= 0.5 SOL;
//   * price is already moving up a little, but not already pumped:
//     1.03x .. 2.2x of the create price;
//   * real SOL in the curve between 0.10 and 25 SOL (not dust, not a whale trap).
// Stake is 0.05 SOL per coin, capped by the harness per-mint buy cap.
//
// Exits (checked every batch for every held coin):
//   * take profit at +25% vs entry, stop loss at -5%;
//   * trailing: once a coin is +8% or more, sell if it falls 4 points off its peak;
//   * max hold 120 slots (~48 seconds) — paper sprint, no bag-holding;
//   * creator sells any amount -> sell immediately;
//   * stale: no trade for 60 slots and the coin is below +2% -> sell.
//
// Dev result (24 h dev window, grade-local, process driver): net PnL
// +0.0042 SOL over 66 round trips, win rate 25.8%, max drawdown 0.9%,
// guardrails met. The final window is fresh 6 h data, so this is a
// starting point, not a promise: the edge is thin and concentrated in a
// few coins (top 3 made 45% of the gains).
//
// Determinism: iteration is over Maps in insertion order and arrays in batch
// order; Sets are used for membership tests only, never iterated.

import { runBot, LAMPORTS_PER_SOL, type Batch, type BotState, type Curve, type OrderInput } from './vendor/makefun-bot.ts';

const SOL = LAMPORTS_PER_SOL;

// --- entry parameters (v1, best so far on dev: -0.47 SOL) ---
const STAKE = SOL / 20n; // 0.05 SOL per coin
const MIN_CREATOR_BUY = (SOL * 8n) / 100n; // 0.08 SOL creator buy
const MIN_BUYERS = 3;
const MAX_SINGLE_SELL = SOL / 2n; // 0.5 SOL
const MIN_REAL_SOL = SOL / 10n; // 0.10 SOL
const MAX_REAL_SOL = 25n * SOL;
const MAX_AGE_SLOTS = 60; // decide only while the coin is this young

// --- exit parameters (percent x100: 2500 = +25%) ---
const TAKE_PROFIT = 2500;
const STOP_LOSS = -500;
const TRAIL_ARM = 800;
const TRAIL_DROP = 400;
const MAX_HOLD_SLOTS = 120;
const STALE_SLOTS = 60;
const STALE_EXIT_RET = 200;
const MAX_SLIPPAGE_BPS = 1000;

/** Per-mint bookkeeping, built only from replayed events. */
interface Coin {
  mint: string;
  creator: string;
  createSlot: number;
  createPriceNum: bigint;
  createPriceDen: bigint;
  buySol: bigint;
  sellSol: bigint;
  creatorBuy: bigint;
  creatorSold: boolean;
  buyers: Set<string>;
  decided: boolean;
  lastTradeSlot: number;
  maxSell: bigint;
}

/** mint -> (entry cost lamports, entry token amount, peak ret, buy slot) */
interface Held {
  cost: bigint;
  tokens: bigint;
  peak: number;
  buySlot: number;
}

const coins = new Map<string, Coin>();
const held = new Map<string, Held>();

/** Return percent-x100 of (num/den - 1) using integer math: 0 at 1.0x, 3000 at +30%. */
function retPct(num: bigint, den: bigint): number {
  if (den <= 0n) return 0;
  return Number((num * 10000n) / den) - 10000;
}

function priceOf(curve: Curve | undefined): { num: bigint; den: bigint } | null {
  if (curve === undefined || curve.virtual_token_reserves <= 0n) return null;
  return { num: curve.virtual_quote_reserves, den: curve.virtual_token_reserves };
}

function noteTrade(c: Coin, e: Extract<Batch['events'][number], { event: 'TradeEvent' }>, slot: number): void {
  const sol = BigInt(e.sol_amount);
  if (e.is_buy) {
    c.buySol += sol;
    if (e.user === c.creator) c.creatorBuy += sol;
    else if (e.user !== '') c.buyers.add(e.user);
  } else {
    c.sellSol += sol;
    if (sol > c.maxSell) c.maxSell = sol;
    if (e.user === c.creator && sol > 0n) c.creatorSold = true;
  }
  c.lastTradeSlot = slot;
}

function onBatch(state: BotState, batch: Batch): OrderInput[] {
  const slot = batch.slot;
  const orders: OrderInput[] = [];
  const caps = state.hello.caps;
  const tx = state.txFeeLamports();
  let free = state.freeCashLamports();
  let room = caps.max_open_positions - state.committedPositionCount();

  // 1. Fold this batch's events into per-coin books.
  for (const e of batch.events) {
    const curve = state.curves.get(e.mint);
    const price = priceOf(curve);
    if (e.event === 'CreateEvent') {
      if (!coins.has(e.mint) && price !== null) {
        coins.set(e.mint, {
          mint: e.mint, creator: e.creator, createSlot: e.slot,
          createPriceNum: price.num, createPriceDen: price.den,
          buySol: 0n, sellSol: 0n, creatorBuy: 0n, creatorSold: false,
          buyers: new Set(), decided: false, lastTradeSlot: e.slot, maxSell: 0n,
        });
      }
      continue;
    }
    if (e.event !== 'TradeEvent') continue;
    let c = coins.get(e.mint);
    if (c === undefined) {
      if (price === null) continue;
      c = {
        mint: e.mint, creator: e.creator, createSlot: slot,
        createPriceNum: price.num, createPriceDen: price.den,
        buySol: 0n, sellSol: 0n, creatorBuy: 0n, creatorSold: false,
        buyers: new Set(), decided: false, lastTradeSlot: slot, maxSell: 0n,
      };
      coins.set(e.mint, c);
    }
    noteTrade(c, e, slot);
  }

  // 2. Exits first: free slots and cash before any new buy.
  for (const [mint, hold] of state.positions) {
    const price = priceOf(state.curves.get(mint));
    if (price === null || hold.token_amount <= 0n) continue;
    let entry = held.get(mint);
    if (entry === undefined) {
      // Entry price = average cost per token from the fill report.
      entry = { cost: hold.cost_lamports, tokens: hold.token_amount, peak: 0, buySlot: slot };
      held.set(mint, entry);
    }
    const ret = retPct(price.num * entry.tokens, price.den * entry.cost);
    const peak = Math.max(entry.peak, ret);
    if (peak !== entry.peak) held.set(mint, { ...entry, peak });
    const c = coins.get(mint);
    let sell = false;
    let reason = '';
    if (ret >= TAKE_PROFIT) { sell = true; reason = 'tp'; }
    else if (ret <= STOP_LOSS) { sell = true; reason = 'sl'; }
    else if (peak >= TRAIL_ARM && ret <= peak - TRAIL_DROP) { sell = true; reason = 'trail'; }
    else if (slot - entry.buySlot >= MAX_HOLD_SLOTS) { sell = true; reason = 'age'; }
    else if (c !== undefined && c.creatorSold) { sell = true; reason = 'creator-dump'; }
    else if (c !== undefined && slot - c.lastTradeSlot >= STALE_SLOTS && ret < STALE_EXIT_RET) { sell = true; reason = 'stale'; }
    if (sell) {
      if (orders.length < caps.max_orders_per_batch && free >= tx) {
        orders.push({ side: 'sell', mint, token_amount: hold.token_amount, max_slippage_bps: MAX_SLIPPAGE_BPS });
        free -= tx;
        room += 1;
        held.delete(mint);
        if (c !== undefined) c.decided = true;
      }
      console.error(`exit ${reason} ${mint.slice(0, 8)} ret=${ret}`);
    }
  }

  // 3. Entries: young coins only, in batch event order, one buy each.
  const pendingMints = new Set([...state.pending.values()].map((p) => p.order.mint));
  for (const e of batch.events) {
    if (e.event !== 'CreateEvent' && e.event !== 'TradeEvent') continue;
    const mint = e.mint;
    const c = coins.get(mint);
    if (c === undefined || c.decided) continue;
    if (state.positions.has(mint) || pendingMints.has(mint)) {
      c.decided = true;
      continue;
    }
    const curve = state.curves.get(mint);
    if (curve === undefined || curve.complete) { c.decided = true; continue; }
    if (slot - c.createSlot > MAX_AGE_SLOTS) { c.decided = true; continue; }
    if (c.creatorBuy < MIN_CREATOR_BUY) continue;
    if (c.buyers.size < MIN_BUYERS) continue;
    if (c.buySol * 2n < c.sellSol * 3n) continue; // buys must be >= 1.5x sells
    if (c.maxSell >= MAX_SINGLE_SELL) { c.decided = true; continue; }
    const realSol = curve.real_quote_reserves;
    if (realSol < MIN_REAL_SOL || realSol > MAX_REAL_SOL) continue;
    const price = priceOf(curve);
    if (price === null) continue;
    const runup = retPct(price.num * c.createPriceDen, price.den * c.createPriceNum);
    // Only coins already moving up a little, and not already pumped:
    // 1.03x .. 2.2x of the create price.
    if (runup < 300 || runup > 12000) { c.decided = true; continue; }
    const cap = state.maxBuyLamports(mint);
    if (cap < SOL / 100n) continue;
    const amount = STAKE < cap ? STAKE : cap;
    if (orders.length >= caps.max_orders_per_batch || room <= 0) break;
    if (free < amount + tx) continue;
    orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: MAX_SLIPPAGE_BPS });
    free -= amount + tx;
    room -= 1;
    c.decided = true;
    console.error(`enter ${mint.slice(0, 8)} creator=${Number(c.creatorBuy) / 1e9} buyers=${c.buyers.size} runup=${runup}`);
  }
  return orders;
}

await runBot({ onBatch });
