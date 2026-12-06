import type { QueryClient } from "@tanstack/react-query";
import { FIX_INVALID, type RunOutcome, type ScreenEditing } from "../screener/screenEditing";
import { firstScreenerWindow, screenEditingFor } from "../screener/useScreenEditing";
import { HOTKEY_ACTIONS, shortcutOf, type ActionKeys } from "../../lib/hotkeys";
import { DESKTOP_QUERY } from "../../lib/media";
import { CREATABLE_WINDOW_KINDS, WINDOW_KINDS } from "../../layout/kinds";
import { chartWindows, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import type { SearchCommand } from "../commands/registry";
import { AccumulateIcon, BacktestIcon, CameraIcon, CopyIcon, EtfIcon, FunnelIcon, GearIcon, HeatmapIcon, IndicatorIcon, KeyboardIcon, ListIcon, LogScaleIcon, MarketIcon, TradesIcon, UndoIcon, WorkspaceIcon } from "../icons";
import { RAIL_PAGES } from "../page-rail/pages";
import { KIND_ICONS } from "../workspace/kindIcons";
import { CHART_LIMIT_REASON, WINDOW_LIMIT_REASON, addWindow, workspaceRoom } from "../workspace/manage";
import { WINDOW_KEYWORDS } from "../workspace/windowPalette";
import { openIndicatorAdd } from "../indicator-command/open";
import { pressScale } from "../indicator-dialog/compareForm";
import { saveSnapshot } from "../snapshot/saveSnapshot";
import { openSystemSettings } from "../system-settings/open";
import { getPhoneChart, getPhoneSurface, isPhoneSurface } from "../surface/surfacePort";

const onDesktop = () => typeof matchMedia === "function" && matchMedia(DESKTOP_QUERY).matches;

const RUN_TOAST: Partial<Record<RunOutcome["kind"], string>> = {
  invalid: FIX_INVALID,
  none: "조건식을 먼저 만들어 주세요",
  blocked: "자료 상태를 확인한 뒤 스크리너를 실행해 주세요",
};

export const screenerRunCommand = (editingOf: (client: QueryClient) => Pick<ScreenEditing, "run">): SearchCommand => ({
  id: "screener-run",
  label: "스크리너 실행",
  keywords: "조건식 검색 screener",
  shortcut: "Ctrl+Enter",
  group: "window",
  icon: FunnelIcon,
  run: async ({ queryClient }) => {
    const selection = useSelectionStore.getState();
    const phoneSurface = getPhoneSurface();
    if (phoneSurface) {
      phoneSurface.openScreener();
    } else {
      useLayoutStore.getState().showWindow("screener", undefined, { activeWindow: selection.activeCell });
    }
    const outcome = await editingOf(queryClient).run();
    const message = outcome.kind === "failed" ? outcome.message : RUN_TOAST[outcome.kind];
    if (message) selection.showToast(message);
  },
});

const PAGE_ICONS = { workspace: WorkspaceIcon, market: MarketIcon, heatmap: HeatmapIcon, etf: EtfIcon, journal: TradesIcon, backtest: BacktestIcon, accumulate: AccumulateIcon } as const;

const addWindowCommands = (): readonly SearchCommand[] => CREATABLE_WINDOW_KINDS.map((kind): SearchCommand => ({
  id: `add-window-${kind}`,
  label: `${WINDOW_KINDS[kind].name} 창 더하기`,
  keywords: WINDOW_KEYWORDS[kind] ? `창 추가 add ${kind} ${WINDOW_KEYWORDS[kind]}` : `창 추가 add ${kind}`,
  group: "window",
  icon: KIND_ICONS[kind],
  run: () => {
    if (isPhoneSurface()) return;
    if (addWindow(kind, workspaceRoom()) === null) useSelectionStore.getState().showToast(kind === "chart" ? CHART_LIMIT_REASON : WINDOW_LIMIT_REASON);
  },
}));

const undoLayoutCommand: SearchCommand = {
  id: "layout-undo",
  label: "배치 되돌리기",
  keywords: "창 레이아웃 undo",
  shortcut: "Ctrl+Z",
  group: "layout",
  icon: UndoIcon,
  run: () => {
    if (isPhoneSurface()) return;
    const layout = useLayoutStore.getState();
    if (layout.steps.length === 0) useSelectionStore.getState().showToast("되돌릴 배치 변경이 없습니다");
    else layout.undoArrangement();
  },
};

const pageCommands = (): readonly SearchCommand[] => RAIL_PAGES.map(({ id, path, label }): SearchCommand => ({
  id: `page-${id}`,
  label: `${label} 열기`,
  keywords: `페이지 이동 ${id}`,
  group: "system",
  icon: PAGE_ICONS[id],
  run: ({ navigate }) => navigate?.(path),
}));

const hotkeySheetCommand: SearchCommand = {
  id: "hotkey-sheet",
  label: "단축키 판 열기",
  keywords: "단축키 키 도움말 help",
  shortcut: "?",
  group: "system",
  icon: KeyboardIcon,
  run: () => useSelectionStore.getState().openHotkeySheet(),
};

export const defaultSearchCommands = (keys: ActionKeys): readonly SearchCommand[] => {
  const onPhone = isPhoneSurface();
  return [
    ...HOTKEY_ACTIONS.flatMap(({ id: actionId, name: label, effect: action }): SearchCommand[] => {
      const shortcut = shortcutOf(keys, actionId);
      switch (action.kind) {
        case "indicators": return [{ id: "indicators", label, shortcut, group: "chart", icon: IndicatorIcon, run: ({ cellId }) => {
          const phoneChart = getPhoneChart();
          if (phoneChart) phoneChart.openIndicators();
          else if (!isPhoneSurface()) openIndicatorAdd(cellId);
        } }];
        case "toggleLog": return [{ id: "log", label, shortcut, group: "chart", icon: LogScaleIcon, run: ({ cellId }) => {
          const phoneChart = getPhoneChart();
          if (phoneChart) {
            phoneChart.setScale(phoneChart.snapshot.scale === "log" ? "normal" : "log");
            return;
          }
          if (isPhoneSurface()) return;
          const layout = useLayoutStore.getState();
          const cell = chartWindows(layout.layout).find((c) => c.id === cellId);
          const next = cell && pressScale(cell.chartSettings, "log");
          if (next) layout.setScale(cellId, next);
        } }];
        case "showWatchlist": return onPhone ? [] : [{ id: "watch-panel", label, shortcut, group: "window", icon: ListIcon, run: () => {
          if (isPhoneSurface()) return;
          useLayoutStore.getState().showWindow("watchlist", undefined, { activeWindow: useSelectionStore.getState().activeCell });
        } }];
        case "systemSettings": return [{ id: "system-settings", label, keywords: "설정 키움 연결 키 system", shortcut, group: "system", icon: GearIcon, run: () => openSystemSettings() }];
        case "snapshot": return [{ id: `snapshot-${action.mode}`, label, shortcut, group: "chart", icon: action.mode === "copy" ? CopyIcon : CameraIcon, run: ({ cellId }) => {
          const phoneChart = getPhoneChart();
          if (isPhoneSurface() && !phoneChart) return;
          return saveSnapshot(phoneChart?.snapshot.cellId ?? cellId, action.mode);
        } }];
        default: return [];
      }
    }),
    screenerRunCommand((client) => screenEditingFor(client, onDesktop() ? firstScreenerWindow() : null)),
    ...(onPhone ? [] : [...addWindowCommands(), undoLayoutCommand]),
    ...pageCommands(),
    hotkeySheetCommand,
  ];
};
