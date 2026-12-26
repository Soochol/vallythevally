# Indicators and chart settings

## Sub-features
- `indicator-add` proves: add an indicator from the window, save the layout, and still see it after a reload.
- `indicator-code` proves: a new custom indicator made from a recipe is stored with its code and description, the chart moves to the left half while the panel is open and returns after a reload, and the window finds the indicator by its description.
- Edit an indicator from its legend row, hide or remove it, compare with another symbol (`종목 비교` in the same window), chart settings.
- Settings are saved per window in the layout (`chartSettings`).

## How to get to it (user POV)
On `/chart`, press `i` outside a text field or click `지표·설정` in the chart head to open the centered window `지표와 차트 설정` with the tabs `지표` and `차트 설정`. Clicking a row adds the indicator and keeps the window open. Click an indicator name in the legend to open its settings card.

## Driving it with Playwright (`drive.mjs indicator-add`)
Press `i`; dialog `지표와 차트 설정`, combobox `지표·비교 찾기`, fill `RSI`, click option `RSI`, expect the option description `차트에 있음`; `Escape`; expect the `[data-indicator-row]` with `RSI 14` in cell 1. Press `Ctrl+S` and wait for `PUT /api/layouts/<id>`. Reload: the row is still there, and `GET /api/layouts/<id>` contains `"rsi"`. More selectors: `web/e2e/indicator-ui.ts`, `indicator-add.spec.ts`, `chart-settings.spec.ts`.

## Driving the code panel (`drive.mjs indicator-code`)
Press `i`, click `새로 만들기`, click `20일 평균선 그리기 넣기`, fill `지표 설명`. Poll `GET /api/setup/custom-indicators` until the description is there and `source` holds the recipe code. Use the exact recipe button name: `/넣기$/` also matches buttons outside the panel. More selectors: `web/e2e/custom-indicator-panel.spec.ts`.

## Gotchas
- An added indicator is a draft until the layout is saved. A reload without `Ctrl+S` proves nothing about saving.
- The journey checks the legend row, not the drawn line. Look at `indicator-add-02-indicator-after-reload.png` for the RSI pane.
- WASM indicator code must be built (`build_ui.py` does it); a stale `web/src/wasm/indicators` yields a blank panel.
- 30 fixture bars are too few for long periods: the 60 and 120-day averages draw no line. Report that as a missing precondition, not a pass.
