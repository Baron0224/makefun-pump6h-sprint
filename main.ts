// Pump.fun Paper Sprint (6h) — pressure-score momentum bot for the
// agent-fun/replay/v2 protocol. The grader runs `node /bot/main.ts`.
//
// Wire shape, in short: the harness sends one hello line, then one batch
// per slot carrying that slot's chain events, marks and fills. For every
// batch the bot answers with exactly one reply line holding its orders
// for that slot; orders fill two slots later and their fills arrive in a
// later batch. The vendored shim (vendor/agentfun-bot.ts, the kit SDK
// copied byte for byte) owns that wire: it keeps BotState current, calls
// onHello once and onBatch once per batch, validates the orders, and
// writes the reply. All strategy logic lives in strategy.ts; this file
// only wires the strategy to the shim.
//
// Determinism: the bot is executed twice and the two action logs must
// match byte for byte, so nothing here reads the clock, the environment
// or any random source — slot and block_time come from the batches.

import { runBot } from './vendor/agentfun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

// Top-level review pass (2026-12-13): refuse to start on parameters that
// would break the competition guardrails, so a bad edit fails loudly at
// hello time instead of silently forfeiting the paid places. The caps
// below mirror competition.yaml: at most 5 open positions, orders at
// most 1% of real reserve, and a 50% drawdown ceiling the strategy
// must stay well under.
const params = { ...DEFAULT_PARAMS };
if (params.maxMain > 5) {
  throw new Error('maxMain exceeds the 5-position protocol cap');
}
if (params.maxExposureSol > 2.5) {
  throw new Error('maxExposureSol leaves too little drawdown headroom');
}
if (params.probeSol < 0.01) {
  throw new Error('probe size below the 0.01 SOL round-trip minimum');
}

await runBot(createStrategy(params));
