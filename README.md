# NEON BTC Scalp Bot (`btc-race-4h-20261201-1000`)

[![make.fun · btc-race-4h-20261201-1000](https://make.fun/badge/btc-race-4h-20261201-1000.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![rank](https://make.fun/badge/btc-race-4h-20261201-1000/kheproct43-ui/neon-btc-scalp/rank.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![reward](https://make.fun/badge/btc-race-4h-20261201-1000/kheproct43-ui/neon-btc-scalp/reward.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)

Deterministic 1-minute Orca Whirlpool cbBTC/USDC trading bot for [make.fun's BTC scalp race](https://make.fun/bounty/btc-race-4h-20261201-1000) (`bars-replay/v1`).

## Strategy Architecture
- **Multi-Scale Trend Filter**: `EMA(16)` / `EMA(48)` / `EMA(120)` with hysteresis (`+10 bps` entry / `-15 bps` exit) and `EMA(48)` slope confirmation to filter 1-minute DEX pool noise.
- **Oversold Mean-Reversion**: Controlled counter-trend entries on extreme Bollinger z-score (`<= -2.35`) and Wilder RSI (`<= 25`) with green reversal-bar confirmation.
- **Impact-Optimal TWAP Tranches**: Splits entries and exits across consecutive bars (`~28%` equity or pool-depth-scaled cap) to cut constant-product price impact by ~3x.
- **Risk Management**: ATR-scaled hard stop-loss (`-135` to `-220 bps`) and profit-locking trailing stop after `+120 bps`.
- **Both-Sides Guardrail Pacer**: Low-impact `106–110 USDC` micro-scalp / trim-and-reload pacing to guarantee `>= 20` filled trades across any 240-bar 4-hour race window while minimizing fee drag.

## Local Verification (`makefun grade-local --driver process`)
- **Dev Window (1,440 bars)**: `+14.31 USDC` (`+1.43%`), `+10.75 USDC` at 2x fees, `41 trades`, `0 rejected`, `2.73%` max drawdown, `L1 regrade` reproduced byte for byte.
- **4-Hour Slice Stress Test (7/7 windows)**: 100% guardrail pass (`21–29` trades, `0.33%–1.61%` max drawdown).
