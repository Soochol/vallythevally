# Indicators and chart settings

## Sub-features
- `indicator-add` proves: add an indicator from the dialog, save the layout, and still see it after a reload.
- Edit an indicator from its legend row, hide or remove it, compare with another symbol (`종목 비교` in the same dialog), chart settings.
- Settings are saved per window in the layout (`chartSettings`).

## How to get to it (user POV)
On `/chart`, press `i` outside a text field to open `지표 더하기`. Click a legend row's number to open its settings in the right panel. The gear in the chart head opens chart settings.

## Driving it with Playwright (`drive.mjs indicator-add`)
Press `i`; dialog `지표 더하기`, combobox `지표·비교 찾기`, fill `RSI`, click option `RSI`, expect `aria-selected="true"`; `Escape`; expect the `[data-indicator-row]` with `RSI 14` in cell 1. Press `Ctrl+S` and wait for `PUT /api/layouts/<id>`. Reload: the row is still there, and `GET /api/layouts/<id>` contains `"rsi"`. More selectors: `web/e2e/indicator-ui.ts`, `indicator-add.spec.ts`, `chart-settings.spec.ts`.

## Gotchas
- An added indicator is a draft until the layout is saved. A reload without `Ctrl+S` proves nothing about saving.
- The journey checks the legend row, not the drawn line. Look at `indicator-add-02-indicator-after-reload.png` for the RSI pane.
- WASM indicator code must be built (`build_ui.py` does it); a stale `web/src/wasm/indicators` yields a blank panel.
- 30 fixture bars are too few for long periods: the 60 and 120-day averages draw no line. Report that as a missing precondition, not a pass.
