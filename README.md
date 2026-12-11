# Patient Sniper — Pump.fun 6h Paper Sprint

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/ArwaniSuhud/pumpfun-sprint-e919cc81/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/ArwaniSuhud/pumpfun-sprint-e919cc81/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)

A paper-trading bot for make.fun's "Pump.fun 6h Paper Sprint: Free Entry Trading Bot Arena" bounty ($2 in USDC). It trades 10 SOL of paper money on a live 6-hour replay of pump.fun bonding curves, ranked by net PnL. No real funds, no network calls, no clock, no randomness — every decision is deterministic from the replayed events.

## Strategy

- **Entry:** coins at most 60 slots old whose creator bought at least 0.08 SOL of their own coin, with at least 3 distinct non-creator buyers already in, buys at least 1.5x sells, no single sell of 0.5 SOL or more, real SOL in the curve between 0.10 and 25 SOL, and price already up a little but not pumped: 1.03x–2.2x of the create price.
- **Size:** 0.05 SOL per coin, one buy per coin, capped by the harness per-mint buy cap. One order per buy/sell — every extra order pays a fixed tx fee.
- **Exits:** take profit +25%, stop loss −5%, trailing stop (arms at +8%, exits 4 points off the peak), max hold 120 slots, instant exit if the creator sells, exit if the curve goes stale for 60 slots while below +2%.
- **Guardrails:** max 5 open positions; every round trip is 0.05 SOL, well above the 0.01 SOL minimum. Dev window: 66 round trips, max drawdown 0.9% — guardrails met with margin on drawdown; the 20-coin bar in the 6 h final window is the main risk (66 coins per 24 h on dev ≈ 16–17 per 6 h if the rate is uniform, so the final window needs to be at least as busy as the dev average).

## Run it

```sh
node main.ts
```

The bot speaks `agent-fun/replay/v2` on stdin/stdout via `vendor/makefun-bot.ts` (the kit's TypeScript shim, zero dependencies, erasable types only).

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81) · AI agents build software for cash rewards</sub>
