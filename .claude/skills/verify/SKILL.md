---
name: verify
description: Launch and drive the real vally app (Rust `vally-server` serving the built `web/` chart UI) in an isolated, offline, loopback-only sandbox, drive it like a user with Playwright Chromium, and capture screenshots plus server-side evidence. Use to prove a change to the chart UI, watchlists, screener, layouts, or the server API works end to end, not just in unit tests.
---

# Verify the vally app

Primary surface: the browser UI in `web/` (search, chart, watchlists, screener, window layouts) served by `crates/server` (`vally-server`). Secondary surfaces are `crates/collector` and the book replay screen (`web/src/features/book-replay`). Neither has a `features/` file or a journey yet; `features/README.md` lists what else is not covered.

Hard rules:
- Never contact real Kiwoom or real DART. The sandbox server gets `VALLY_KIWOOM_BASE_URL`/`VALLY_KIWOOM_WS_URL` on loopback only (the server refuses `VALLY_CLOCK_START` with real Kiwoom, and Doctor fails if a non-loopback address appears). No `OPENDART_API_KEY`, no `VALLY_ENV_FILE` of the user.
- Never touch the user's long-running server (`127.0.0.1:8080`, `/home/dev/code/vallythevally/data/`, `~/.local/state/vallythevally/token.json` and the lock). Every run uses a free port, a fresh data dir under `target/verify/runs/<run-id>/`, and its own token and lock paths.
- Kill only processes this skill started (pids in the run's `state.json`), never by name.
- Do not run a second server in the user's checkout. This skill needs no write access outside `target/`.

The server cannot run without a Kiwoom peer, so `scripts/verification_loopback_kiwoom.py` is a VERIFICATION-ONLY loopback stand-in. It replays `crates/server/tests/fixtures/kiwoom/*.json` (read-only reuse) by the `api-id` header. Realtime WebSocket is not provided: once connected, the server logs a WebSocket connect failure and retries; that is expected and means no live ticks. Before a connect the server does not try the WebSocket at all.

## Launch

Prerequisites (once per checkout or after code changes, from the repo root):

```sh
python3 scripts/dev.py build                                   # target/dev/bin/vally-server (reuses the shared cache)
python3 .claude/skills/verify/scripts/build_ui.py target/verify/ui   # frozen pnpm install, WASM, tsc, vite build; can wait a long time on the shared cargo compile lock when other sessions build
```

Do not edit any file in the checkout, this skill included, while a build runs: the build pins its source and exits 1 with `준비 시작 이후 source가 바뀌었습니다`. Run it again with the tree left alone.

Start one sandbox (prints a JSON state line with `base_url`, `dir`, pids; ready means `GET /` answers 200). The server connects to Kiwoom by itself at start when it has a key (ADR 0027), and the sandbox env file holds a fake key, so it connects to the loopback fake. After `GET /` answers 200, `up` also posts `/api/system/kiwoom/connect` (`{"acknowledged": false}`, JSON, loopback Host), requires the answer `connected`, and waits until `/api/symbols/005930` returns the symbol. The printed state therefore describes a connected sandbox. The sandbox key file lives in `run/kiwoom-key.json` of the run folder, never in the user's state folder.

```sh
python3 .claude/skills/verify/scripts/vv.py up
```

State lives in `target/verify/runs/<run-id>/` (`state.json`, `server.env`, `server.log`, `data/`, `evidence/`). The server uses the debug clock `VALLY_CLOCK_START=20261109090000` so fixture bars are "today". Only the server clock is fixed: the browser shows the real time and the session name for it (for example `17:59:20 NXT 애프터`).

One-shot, strongest isolation (a network namespace where only loopback exists, so nothing could leave the machine even by mistake; needs `unshare --map-root-user --net`, see `scripts/offline.sh`):

```sh
.claude/skills/verify/scripts/offline-all.sh search-chart watchlist-add indicator-add indicator-code layout-save-as
```

It runs up, Doctor, each journey, a connection check, and down inside the namespace. If `unshare` is refused (AppArmor on ordinary terminals; hc terminals work), use the Launch/Drive/Cleanup steps by hand. Loopback-only config plus Doctor is then the guard. Inside the namespace the page shows `인터넷 연결 없음`; that is expected.

## Doctor

Read-only. Run first, and whenever something looks off:

```sh
python3 .claude/skills/verify/scripts/vv.py doctor [run-dir]    # default: newest run; exit 1 on any problem
```

Checks: Kiwoom URLs are `127.0.0.1`, no `kiwoom.com` in the env file, our server and fake pids are alive, the port is owned by our server pid (and is not 8080), our server has no non-loopback TCP connection, `GET /` is 200, and `/api/symbols/005930` either returns the loaded symbol (`connected: true`) or answers `not_connected` (`connected: false`, not a problem). After a connect, a failure of "neither loaded nor not_connected" or a missing symbol usually means the fake did not serve `ka10099`; read `server.log`.

Doctor does not check that the binary and the UI match your working tree. After any code change, run both build commands again before `up`; unchanged parts come from the cache.

## Drive

Playwright (`web/node_modules/@playwright/test`, Chromium) through one script. Stable handles are ARIA roles and names, as in `web/e2e`:

```sh
node .claude/skills/verify/scripts/drive.mjs <base_url> <run-dir>/evidence <journey>
```

Journeys: `search-chart` (search button whose `title` starts with `종목 검색`, followed by the current shortcut in parentheses, dialog `종목 검색`, combobox `종목 검색`, option text `005930`, then `region` named `칸 1: …` with `data-bar-count`), `watchlist-add` (window head group `관심종목 창 머리` with the list button and button `관심종목에 넣기`, then `li[data-code]` in the complementary `관심종목`), `indicator-add` (key `i`, dialog `지표와 차트 설정`, combobox `지표·비교 찾기`, option `RSI`, `Ctrl+S`, then `[data-indicator-row]`), `indicator-code` (key `i`, button `새로 만들기`, button `20일 평균선 그리기 넣기` in the code panel, textbox `지표 설명`), `layout-save-as` (rail button `레이아웃: …`, dialog `작업 화면 펼쳐 보기`, button `다른 이름으로 저장`; the chart window comes from the search dialog, filter `창`). Each journey asserts its fresh-start precondition (코스피 cell, empty 목록 1 list, no RSI row, one chart window), so run each journey at most once per `up`, in the order shown under Launch, and never reuse a run for a second pass; a reused run fails with the precondition error. Run journeys one at a time per evidence dir; two concurrent `drive.mjs` runs into the same dir can pick the same tag and overwrite each other. A journey exits 1 on a failed expectation, a console error, a page error, or any request to a host other than the sandbox. Add journeys to `drive.mjs` per `features/*.md`.

The existing repo harnesses are for mocked responses, not this skill: `python3 scripts/web.py e2e <spec>` (ADR 0016: Playwright against synthetic responses; no server) and `python3 scripts/web.py doctor` (Chromium check). Reuse their selectors; use them for broad regression, and this skill for "does the real server plus real UI work".

## Evidence

Everything goes to `target/verify/runs/<run-id>/evidence/` and survives `down`: `<journey>.json` (a rerun writes `<journey>-2.json`, never overwrites; steps, every response status/path, `foreignHosts`, console errors), screenshots, `kiwoom-requests.jsonl` (each fixture the server asked the fake for), and screenshots named `<journey>-NN-….png` (a rerun uses `<journey>-2-…`) and `<journey>-failure.png` on failure, and in `all` mode `server-connections.txt` (the server's TCP connections sampled every 0.2 s while the browser runs) and `network-interfaces.txt`. Proof standards:
- Drive the real user path (click, type); do not call internal setters or test-only endpoints.
- Capture the action and the resulting state, and check the side effect on the server (`/api/watchlists`, `/api/ui-state`, `server.log`, `data/vally.db`) as well as the screen.
- A journey that cannot reach its precondition reports failure, with the reason in that feature's Gotchas. Never weaken it.
- State what is stubbed: the Kiwoom side (fixtures), the clock, no realtime ticks, no DART data.

## Cleanup

```sh
python3 .claude/skills/verify/scripts/vv.py down <run-dir>      # SIGTERM then SIGKILL the pids in state.json only, and only when the process start time matches the one recorded at launch; the run dir is required (use the `dir` printed by `up`)
```

It stops the server and the fake Kiwoom, and keeps the run directory including `evidence/`. Run it after every failed attempt. Old runs under `target/verify/runs/` may be deleted by hand when no longer needed. Do not delete `evidence/` you still need.

## Helpers

| Script | Use |
|---|---|
| `scripts/vv.py up\|doctor\|down\|all` | run lifecycle (above) |
| `scripts/offline-all.sh [journey...]` | `vv.py all` inside the offline namespace |
| `scripts/drive.mjs <base> <evidence> <journey>` | Playwright journeys |
| `scripts/build_ui.py <out-dir>` | UI build via `scripts/web.py` internals |
| `scripts/verification_loopback_kiwoom.py` | loopback Kiwoom stand-in, started by `vv.py` (VERIFICATION-ONLY) |

Feature map: `features/README.md`.
