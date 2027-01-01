# Feature map

The maintained list of what a user can do in the app and how to prove it. Read this index, then use the feature file as the recipe.

## Baseline preconditions

- A sandbox started by this run (`vv.py up` or `offline-all.sh`), and `vv.py doctor <run-dir>` prints `"ok": true`.
- Fresh data: layout `기본` with one 코스피 daily chart, an empty watchlist `목록 1`, and an empty screener store.
- Never drive an instance that this run did not start.

## Features

| Feature | File | Journey in `drive.mjs` |
|---|---|---|
| Symbol search and chart | [chart-search.md](chart-search.md) | `search-chart` |
| Watchlists | [watchlists.md](watchlists.md) | `watchlist-add` |
| Indicators and chart settings | [indicators.md](indicators.md) | `indicator-add`, `indicator-code` |
| Window layouts | [layouts.md](layouts.md) | `layout-save-load`, `layout-save-as` |
| Screener | [screener.md](screener.md) | none: the sandbox has no KRX daily data |

A journey covers only the sub-features its file marks with its name. Report the others as not verified.

## Not covered

- Pages `/`, `/etf`, `/backtest`, `/journal`, `/heatmap`. They open in the sandbox, but mostly show empty or error states because the stand-in has no data for them.
- The book replay screen (`web/src/features/book-replay`), orders, the phone layout, and `crates/collector`.
- The multi-user front door (`crates/api`, `crates/feed-hub`): login, community, chat. This sandbox runs `vally-server` only.
- Financials (DART) need real or `dart-smoke` data; see `web.py live` in `docs/web-checks.md`.

Add a feature file and a journey when you verify one of these.
