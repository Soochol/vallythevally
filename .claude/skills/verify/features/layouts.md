# Window layouts

## Sub-features
- `layout-save-as` proves: add a chart window, save under a new name, reopen it after a reload, and leave the original unchanged.
- Switch, rename and delete layouts; move, dock, tab and link windows (ADR 0019).
- Layouts persist at `/api/layouts/<id>`; the last one used is `lastLayoutId` in `/api/ui-state`.

## How to get to it (user POV)
On `/`, the top bar has the layout button (`기본` at first), `열린 창`, and `+ 창`. `Ctrl+S` saves the current layout.

## Driving it with Playwright (`drive.mjs layout-save-as`)
In toolbar `차트 도구 막대`: click button `창 더하기`, then the menu item starting with `차트`; region `칸 2: …` appears and the layout button shows `변경됨`. Click the button named `레이아웃: …`; in menu `레이아웃` click `다른 이름으로 저장`, fill textbox `레이아웃 이름` with `복기`, click `저장`. Reload: the button is named `레이아웃: 복기` and cell 2 is back. On the server, the copy holds 2 chart windows and the original still holds 1. More selectors: `web/e2e/win-layouts.spec.ts`, `win-journey.spec.ts`, `win-canvas.spec.ts`.

## Gotchas
- `web/e2e` seeds layouts through `scenario.documents`; the real server starts with the default layout. A journey must create layouts through the UI.
- A fresh sandbox is in canvas mode (`placementMode: "canvas"`), so windows have no `role=tab` until the user docks or tabs them.
