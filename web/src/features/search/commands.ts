import type { QueryClient } from "@tanstack/react-query";
import { FIX_INVALID, type RunOutcome, type ScreenEditing } from "../screener/screenEditing";
import { firstScreenerWindow, screenEditingFor } from "../screener/useScreenEditing";
import { HOTKEY_ACTIONS, shortcutOf, toolActionId, type ActionKeys } from "../../lib/hotkeys";
import { DESKTOP_QUERY } from "../../lib/media";
import { CREATABLE_WINDOW_KINDS, kindSpec, WINDOW_KINDS, type WindowId } from "../../layout/kinds";
import { layoutCommands, useLayoutsStore } from "../layouts/controller";
import { useSelectionStore } from "../../stores/selection";
import { createElement } from "react";
import { MODES } from "../../chart/drawings/modes";
import { TOOLS } from "../../chart/drawings/tools";
import type { CommandIcon, SearchCommand } from "../commands/registry";
import { BacktestIcon, BriefIcon, CalendarIcon, CameraIcon, ChatIcon, CopyIcon, DockIcon, DocumentIcon, EtfIcon, FunnelIcon, CogIcon, HeatmapIcon, Icon, IndicatorIcon, KeyboardIcon, ListIcon, LogScaleIcon, MailIcon, MarketIcon, MonitorIcon, PenIcon, RedoIcon, SlidersIcon, TidyIcon, TradesIcon, UndoIcon, WorkspaceIcon } from "../../ui/icons";
import { isPublicMode } from "../../api/serverMode";
import { isOperator } from "../../session/session";
import { useAccountStore } from "../../stores/account";
import { railPagesFor } from "../page-rail/pages";
import { CHART_LIMIT_REASON, WINDOW_LIMIT_REASON, addWindow, workspaceRoom } from "../workspace/manage";
import { WINDOW_KIND_ICONS } from "../workspace/windowKindIcons";
import { applyArrangementHistory, leaveChartCellAfterDialogCloses } from "../workspace/useArrangementKeys";
import { saveSnapshot } from "../snapshot/saveSnapshot";
import { openSystemSettings } from "../system-settings/open";
import { getWorkspaceSurface } from "../surface/workspaceSurface";
import { setPlacementMode } from "../workspace/canvasCommands";
import { useUiStore } from "../../stores/ui";
import { useCommPanelStore } from "../../stores/commPanel";
import { toggleDrawingMode, useDrawingSession } from "../../stores/drawingSession";
import { appliedThemeMode, chooseThemeMode } from "../../persist/theme";
import { passVisitorGate } from "../../stores/visitorGate";

const onDesktop = () => typeof matchMedia === "function" && matchMedia(DESKTOP_QUERY).matches;

const RUN_TOAST: Partial<Record<RunOutcome["kind"], string>> = {
  invalid: FIX_INVALID,
  none: "조건식을 먼저 만들어 주세요",
  blocked: "자료 상태를 확인한 뒤 조건검색을 실행해 주세요",
};

export const screenerRunCommand = (editingOf: (client: QueryClient) => Pick<ScreenEditing, "run">): SearchCommand => ({
  id: "screener-run",
  label: "조건검색 실행",
  keywords: "조건식 검색 screener 스크리너",
  shortcut: "Ctrl+Enter",
  group: "window",
  icon: FunnelIcon,
  run: async ({ queryClient }) => {
    const selection = useSelectionStore.getState();
    getWorkspaceSurface().openScreener();
    const outcome = await editingOf(queryClient).run();
    const message = outcome.kind === "failed" ? outcome.message : RUN_TOAST[outcome.kind];
    if (message) selection.showToast(message);
  },
});

export const PAGE_ICONS = { workspace: WorkspaceIcon, market: MarketIcon, brief: BriefIcon, calendar: CalendarIcon, heatmap: HeatmapIcon, etf: EtfIcon, board: DocumentIcon, requests: MailIcon, journal: TradesIcon, backtest: BacktestIcon, ops: SlidersIcon } as const;

const addWindowCommands = (): readonly SearchCommand[] => CREATABLE_WINDOW_KINDS.map((kind): SearchCommand => ({
  id: `add-window-${kind}`,
  label: `${WINDOW_KINDS[kind].name} 창 더하기`,
  keywords: ["창 추가 add", kind, kindSpec(kind).keywords].filter(Boolean).join(" "),
  group: "window",
  icon: WINDOW_KIND_ICONS[kind],
  run: () => {
    if (!getWorkspaceSurface().supportsWindowLayout || !passVisitorGate({ window: kind })) return;
    if (addWindow(kind, workspaceRoom()) === null) useSelectionStore.getState().showToast(kind === "chart" ? CHART_LIMIT_REASON : WINDOW_LIMIT_REASON);
  },
}));

const layoutCommand = (definition: Omit<SearchCommand, "run" | "group">, apply: () => void): SearchCommand => ({
  ...definition,
  group: "layout",
  run: ({ cellId }) => {
    if (!getWorkspaceSurface().supportsWindowLayout) return;
    apply();
    leaveChartCellAfterDialogCloses(cellId);
  },
});

const undoLayoutCommand = layoutCommand({ id: "layout-undo", label: "배치 되돌리기", keywords: "창 레이아웃 undo", shortcut: "Ctrl+Z", icon: UndoIcon }, () => applyArrangementHistory("undo"));

const redoLayoutCommand = layoutCommand({ id: "layout-redo", label: "배치 다시 하기", keywords: "창 레이아웃 redo", shortcut: "Ctrl+Shift+Z", icon: RedoIcon }, () => applyArrangementHistory("redo"));

const tidyLayoutCommand = (docked: boolean) => layoutCommand({ id: "layout-tidy", label: docked ? "기본 배치로" : "가지런히 놓기", keywords: "창 레이아웃 정리 겹침 기본 tidy", icon: TidyIcon }, () => layoutCommands.resetPlacement());

const placementModeCommand = (docked: boolean) => layoutCommand({ id: "layout-placement-mode", label: docked ? "캔버스 배치로 바꾸기" : "도킹 배치로 바꾸기", keywords: "창 배치 방식 도킹 캔버스 떠 있는 dock canvas floating", icon: DockIcon }, () => {
  if (useLayoutsStore.getState().phase !== "ready") return;
  setPlacementMode(docked ? "canvas" : "dock");
});

const DRAWING_COMMAND_ICONS: ReadonlyMap<string, CommandIcon> = new Map(
  [...TOOLS.map(({ tool, icon }) => [toolActionId(tool), icon] as const), ...MODES.map(({ id, icon }) => [`mode:${id}`, icon] as const)]
    .map(([id, path]) => [id, ({ size }) => createElement(Icon, { size, path })]),
);

const drawingCommand = (id: string, label: string, shortcut: string | undefined, start: (cellId: WindowId) => void): SearchCommand => ({
  id,
  label,
  keywords: "그리기 드로잉 도구 drawing",
  shortcut,
  group: "drawing",
  icon: DRAWING_COMMAND_ICONS.get(id) ?? PenIcon,
  run: ({ cellId }) => {
    const chart = getWorkspaceSurface().activeChart(cellId);
    if (chart) start(chart.cellId);
  },
});

const pageCommands = (): readonly SearchCommand[] =>
  railPagesFor(isPublicMode(), {
    operator: isOperator(),
    signedIn: useAccountStore.getState().status?.state === "signed_in",
  }).map(({ id, path, label }): SearchCommand => ({
  id: `page-${id}`,
  label: `${label} 열기`,
  keywords: `페이지 이동 ${id}`,
  group: "system",
  icon: PAGE_ICONS[id],
  run: ({ navigate }) => {
    if (passVisitorGate({ page: id })) navigate?.(path);
  },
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

export interface DefaultSearchCommandsOptions {
  readonly desktop?: boolean;
}

const isPhoneCommandSurface = (desktopOverride?: boolean): boolean => {
  if (!getWorkspaceSurface().supportsWindowLayout) return true;
  if (desktopOverride !== undefined) return !desktopOverride;
  return typeof matchMedia === "function" && !matchMedia(DESKTOP_QUERY).matches;
};

export const defaultSearchCommands = (
  keys: ActionKeys,
  options: DefaultSearchCommandsOptions = {},
): readonly SearchCommand[] => {
  const surface = getWorkspaceSurface();
  const phone = isPhoneCommandSurface(options.desktop);
  const docked = useUiStore.getState().prefs.placementMode === "dock";
  return [
    ...HOTKEY_ACTIONS.flatMap(({ id: actionId, name: label, effect: action }): SearchCommand[] => {
      const shortcut = phone ? undefined : shortcutOf(keys, actionId);
      switch (action.kind) {
        case "indicators": return [{ id: "indicators", label, shortcut, group: "chart", icon: IndicatorIcon, run: ({ cellId }) => {
          getWorkspaceSurface().activeChart(cellId)?.openIndicators();
        } }];
        case "toggleLog": return phone ? [] : [{ id: "log", label, shortcut, group: "chart", icon: LogScaleIcon, run: ({ cellId }) => {
          getWorkspaceSurface().activeChart(cellId)?.toggleLog();
        } }];
        case "showWatchlist": return !phone && surface.supportsWatchlistWindow ? [{ id: "watch-panel", label, shortcut, group: "window", icon: ListIcon, run: () => {
          const active = getWorkspaceSurface();
          if (active.supportsWatchlistWindow) active.showWatchlist();
        } }] : [];
        case "systemSettings": return [{ id: "system-settings", label, keywords: "설정 키움 연결 키 system", shortcut, group: "system", icon: CogIcon, run: () => openSystemSettings() }];
        case "snapshot": return phone ? [] : [{ id: `snapshot-${action.mode}`, label, shortcut, group: "chart", icon: action.mode === "copy" ? CopyIcon : CameraIcon, run: ({ cellId }) => {
          const chart = getWorkspaceSurface().activeChart(cellId);
          if (chart) return saveSnapshot(chart.cellId, action.mode);
        } }];
        case "tool": return phone ? [] : [drawingCommand(actionId, label, shortcut, (cellId) => useDrawingSession.getState().setTool(cellId, action.tool))];
        case "mode": return phone ? [] : [drawingCommand(actionId, label, shortcut, () => toggleDrawingMode(action.mode))];
        case "command": switch (action.command) {
          case "chat": return phone ? [] : [{ id: "chat", label, keywords: "대화 chat", shortcut, group: "system", icon: ChatIcon, run: () => useCommPanelStore.getState().toggleChat() }];
          case "theme": return phone ? [] : [{ id: "theme", label, keywords: "화면 색 테마 어둡게 밝게 theme dark light", shortcut, group: "system", icon: MonitorIcon, run: () => chooseThemeMode(appliedThemeMode() === "dark" ? "light" : "dark") }];
          default: return [];
        }
        default: return [];
      }
    }),
    ...(phone ? [] : [screenerRunCommand((client) => screenEditingFor(client, onDesktop() ? firstScreenerWindow() : null))]),
    ...(!phone && surface.supportsWindowLayout ? [...addWindowCommands(), tidyLayoutCommand(docked), placementModeCommand(docked), undoLayoutCommand, redoLayoutCommand] : []),
    ...pageCommands(),
    ...(phone ? [] : [hotkeySheetCommand]),
  ];
};
