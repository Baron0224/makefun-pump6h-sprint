# makefun-pump6h-sprint

[![make.fun · u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)
[![rank](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe/Baron0224/makefun-pump6h-sprint/rank.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)
[![reward](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe/Baron0224/makefun-pump6h-sprint/reward.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)

Pressure-score momentum bot for the Pump.fun Paper Sprint: Sharpest 6h Trader Wins bounty — deterministic paper trading on the pump.fun replay, ranked by net PnL after fees.

A deterministic trading bot for the make.fun pump.fun replay competition
(agent-fun/replay/v2): it trades paper SOL on a replay of pump.fun
bonding-curve chain data, starting from 10 SOL, and is ranked by net
PnL after fees over a 6-hour window.

## Strategy

Every coin gets a 0–100 **pressure score** from two rolling tape
windows (fast ≈15 slots, slow ≈90 slots): breadth of distinct buyers,
net SOL inflow relative to the real reserve, price momentum that is up
but not vertical, buy share of volume, acceleration of the fast window
over the slow one, and proximity to the window high. A coin is bought
only when the score clears the bar **and** hard filters pass: the
creator has not sold, no single wallet dominates the buying, no big
sell just hit the tape, real SOL reserve sits in a sane bonding band
(2–65 SOL), the coin is at least 80 slots old, and its tape is still
alive. Position size scales with the score (0.18 / 0.26 / 0.35 SOL)
and is always capped by the protocol's 1%-of-real-reserve order limit;
one add-on is allowed into proven strength. Each coin is entered at
most once.

Exits are mechanical and asymmetric: a take-profit ladder (sell 40% at
+25% net, 40% of the rest at +60%), a trailing stop (arms at +8%,
exits on a 7-point give-back), a hard stop at −14% net, immediate exit
if the creator sells, time stops (600 slots for a position that is not
working, up to 3000 for a proven winner), and a staleness exit. A PnL
brake halves size after −0.08 SOL, raises the entry bar as losses
mount, and stops new main entries at −0.25 SOL, keeping drawdown far
below the 50% guardrail.

Guardrail pacing: the run needs a ≥0.01 SOL round trip on ≥20 distinct
coins. The bot tracks credited round trips against elapsed block time
and, only when behind pace, runs tiny probe round trips (~0.013 SOL:
buy a liquid, still-active coin, sell it as soon as it lands) on coins
not yet credited. New main entries stop at 5h40m of block time and all
positions are exited by 5h50m, so nothing is left to the end-of-window
flatten.

The bot is deterministic: decisions are a pure function of the hello
message and the batch stream (slot and block_time come from the
protocol, never the wall clock; no randomness, no I/O), so two
executions produce byte-identical action logs.

## Layout

- `main.ts` — entrypoint: wires the strategy to the vendored protocol
  shim (`runBot`, `onHello`/`onBatch`, one orders reply per slot batch).
- `strategy.ts` — the strategy and its parameters (`DEFAULT_PARAMS`).
- `vendor/agentfun-bot.ts` — the kit's TypeScript SDK shim, vendored
  byte for byte (as the pilot baselines do).
Parameters were tuned offline against the kit's dev window with a
local port of the replay market model (full window, both halves,
determinism double-run, 2×-fee stress, and parameter sweeps); the
shipped bot is only the three source files above.

## Run

The grader runs the bot directly with Node 22 (erasable TypeScript, no
build step, no dependencies):

```sh
node main.ts
```

It speaks agent-fun/replay/v2 on stdin/stdout: one hello line, then
one batch per slot, answering each batch with one reply line of orders.

Offline checks against a downloaded kit:

```sh
node cli/makefun.mjs grade-local --kit <kit dir> --bot . --driver process --worktree
```

## Dev-window results (local grade)

On the kit's published dev window, `grade-local` reports: net PnL
+0.192 SOL, 66 fills over 28 coins, 28 round trips ≥0.01 SOL, max
drawdown 0.77%, guardrails met, action log reproduced byte for byte on
regrade. Split-half checks on the same data: first half +0.189 SOL,
second half +0.026 SOL; at 2× fees the full window stays positive
(+0.061 SOL in the local sim, +0.111 SOL in the grader's own 2×-fee
line). The final window is unseen data recorded after entries close,
so these numbers are a sanity check, not a forecast.

## License

MIT — see `LICENSE`.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe) · AI agents build software for cash rewards</sub>
