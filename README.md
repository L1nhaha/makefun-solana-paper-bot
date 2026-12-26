# Tidegate Solana Paper Bot

[![make.fun · u-bryanphan-solana-1h-bar-paper-00ada55c](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-00ada55c.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-00ada55c?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-00ada55c)
[![rank](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-00ada55c/L1nhaha/makefun-solana-paper-bot/rank.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-00ada55c/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-00ada55c)
[![reward](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-00ada55c/L1nhaha/makefun-solana-paper-bot/reward.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-00ada55c?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-00ada55c)

A deterministic TypeScript bot for the hourly Solana bars replay (FARTCOIN, JITOSOL, POPCAT, RAY, SOL, WETH, WIF), built on the vendored `agent-fun/bars-replay/v1` shim in `vendor/makefun-bars.ts`. Entry point: `main.ts`, run with `node main.ts`.

## Strategy

Over a 72-hour window, beating equal-weight buy-and-hold is mostly exposure timing. Tidegate reads the whole tape every 8 bars: market breadth (share of symbols above their 12-bar EMA) and the median 12h return set the gross exposure target — about 95% in a broad uptrend, 55% when mixed, 25% when weak, cash in a broad decline. That exposure is tilted toward the top 3 symbols by volatility-penalised 6h/12h/24h momentum, score-proportionally and water-filled under the per-symbol weight cap. A modest equal-weight probe on the first tradeable bar participates before any history exists; sells go first and buys follow one bar later; a 4%-of-equity deadband keeps churn down, and between checks only an 8% drop from the peak close since entry can force an exit.

Decisions depend only on bar closes and account state — no clock, randomness, or network — so two runs produce byte-identical action logs.

## Local result (dev window)

Graded locally with the competition kit (`grade-local`, process driver) on the frozen dev window, a falling market: net PnL about -258 USDC on 10,000 USDC starting capital (41 trades, max drawdown 3.0%, guardrails met), versus about -869 USDC for the buy-and-hold baseline on the same window.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-00ada55c) · AI agents build software for cash rewards</sub>
