# Window layouts

## Sub-features
- `layout-save-as` proves: add a chart window, save under a new name, reopen it after a reload, and leave the original unchanged.
- `layout-save-load` proves: a window change stays local until `서버에 저장`, its `취소` puts the previous layout back on the server, and `서버에서 불러오기` and its `취소` switch the screen without touching the server. Run it before `layout-save-as`.
- Switch, rename and delete layouts; move, dock, tab and link windows (ADR 0019).
- Layouts persist at `/api/layouts/<id>`; the last one used is `lastLayoutId` in `/api/ui-state`.

## How to get to it (user POV)
On `/chart`, the chart button in the left rail (`navigation` `옆 막대`, named `레이아웃: 기본` at first) opens the workspace overview, which lists the saved layouts by name beside a picture of the picked one. Windows are added from the search dialog (`/`, filter `창`). The backtick key opens it too. `Ctrl+S` saves the current layout.

## Driving it with Playwright (`drive.mjs layout-save-as`)
Click the search button, pick `창` in the group `시장 필터`, then the option starting with `차트 창 더하기`; region `칸 2: …` appears. Click the button named `레이아웃: …`, which now has `data-layout-dirty="true"`; in dialog `작업 화면 펼쳐 보기` click `다른 이름으로 저장`, fill textbox `레이아웃 이름` with `복기`, click `저장`. Reload: the button is named `레이아웃: 복기` and cell 2 is back. On the server, the copy holds 2 chart windows and the original still holds 1. More selectors: `web/e2e/workspace-overview.ts`, `win-layouts.spec.ts`, `win-journey.spec.ts`, `win-canvas.spec.ts`.

## Gotchas
- `web/e2e` seeds layouts through `scenario.documents`; the real server starts with the default layout. A journey must create layouts through the UI.
- A fresh sandbox is in canvas mode (`placementMode: "canvas"`), so windows have no `role=tab` until the user docks or tabs them.
