# Screener

## Sub-features
- Condition sentences run against the KRX daily store; result table; open a result on the chart.
- Preset conditions such as `60일 신고가` and `거래 급증`; `새 조건식` opens the editor.
- Update band with the store state and `처음 받기`.

## How to get to it (user POV)
On `/chart`, the `스크리너` window is open at the lower right from the start.

## Driving it with Playwright (no journey)
`panel = getByRole("complementary", {name: "스크리너"})`. In a fresh sandbox it shows `아직 받은 KRX 일봉이 없습니다`, and `GET /api/screener/status` answers `"lastDay":null`. That proves only the empty state. Selectors for a full run: `web/e2e/screener-page.ts` (`results` region `결과`, `tr[data-code]`).

## Gotchas
- The store is empty: the sandbox sets `VALLY_SCREENER_UPDATE_ON_START=off`, and the stand-in has no KRX daily-collection fixtures (`crates/server/tests/support/krx.rs` builds them in code). A journey that runs a condition must fail here until those fixtures exist. Do not weaken it to the empty state.
