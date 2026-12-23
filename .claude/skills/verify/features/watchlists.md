# Watchlists

## Sub-features
- `watchlist-add` proves: add a symbol from the window head; it survives a reload.
- Lists (default 목록 1), groups that are subsets of a list (ADR 0017, 0018), add/remove symbols, reorder, undo.
- Persisted by the server (`/api/watchlists`, SQLite `data/vally.db`), so they survive a reload and a server restart.

## How to get to it (user POV)
Right dock panel `관심종목`. The head has the list menu, the count and one `[+ 종목]` button (accessible name `관심종목에 넣기`, opens a symbol search). A new group comes from the list menu item `새 그룹` or from the `새 그룹` slot at the bottom of the list (hidden while the list has no symbols); on desktop a row dragged onto the slot moves into a new group (Ctrl copies).

## Driving it with Playwright (`drive.mjs watchlist-add`)
`head = getByRole("group", {name: /^관심종목( \d+)? 창 머리$/})` holds the list button and `관심종목에 넣기`; `panel = getByRole("complementary", {name: "관심종목"})` holds the rows. Click `관심종목에 넣기` in `head`; dialog `관심종목에 넣을 종목 검색`, combobox `종목 검색`, fill `삼성전자`, click option `005930`; expect `li[data-code="005930"]` in `panel`. Side effect: poll `GET /api/watchlists` until it contains `005930`, `reload`, the row is still there, server body `{"lists":[{"name":"목록 1","symbols":["005930"]…}]}`. More selectors: `web/e2e/watchlists.spec.ts`, `watchlist-groups.spec.ts`, `watchlist-undo.spec.ts`.

## Gotchas
- The row price (50,000 for 005930, from `ka10095`) does not match the chart price (193,400, from `ka10081`). They are separate fixtures, not a bug.
- An empty list also offers `종목 넣기` and preset chips such as `+ 반도체 6`. `watchlist-add` does not use them.
- Prices never tick: there is no WebSocket in the sandbox.
- Persistence across a server restart is not yet a journey. To prove it, `down` and `up` do not share a data dir (each run is fresh); start the server again by hand with the same `server.env`.
