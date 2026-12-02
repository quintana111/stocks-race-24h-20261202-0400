# stocks-race-24h-20261202-0400

[![make.fun](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/competitions/stocks-race-24h-20261202-0400)
[![rank](https://make.fun/badge/stocks-race-24h-20261202-0400/quintana111/stocks-race-24h-20261202-0400/rank.svg)](https://make.fun/competitions/stocks-race-24h-20261202-0400/leaderboard)
[![reward](https://make.fun/badge/stocks-race-24h-20261202-0400/quintana111/stocks-race-24h-20261202-0400/reward.svg)](https://make.fun/competitions/stocks-race-24h-20261202-0400)

Trading bot for the make.fun stocks-race 24h bounty ($100, top 50). It answers the
`hello` handshake, then processes each `batch` of bars and emits `orders` per `bar`,
rebalancing a two-sleeve portfolio under the competition's order limits.

## Strategy

- **CORE sleeve (50% equity):** top 2 assets by trailing 240-min return, each only if
  above +30 bps, 50% of equity each, rebalanced every 60 bars.
- **TACTICAL sleeve (up to 50% equity):** among positive-240-min assets, top 2 by trailing
  45-min return above +20 bps, 20% each, rebalanced every 15 bars.
- **Exits:** an asset is sold when its 45-min return falls to −20 bps or it drops out of
  its sleeve; no orders are placed on the final batch. Max 16 orders per reply,
  `max_slippage_bps` 100.

## Grade locally

```sh
# from the repo root
makefun grade
```

The bot uses the vendored `./vendor/makefun-bars.ts` shim for bar access.
