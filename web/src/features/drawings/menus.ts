import { createElement } from "react";
import type { Period } from "../../api/generated/Period";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { kstDateOf as barKstDate, jumpTargets } from "../../chart/barJump";
import type { DrawingSurface } from "../../chart/drawings/DrawingSurface";
import { inScope } from "../../chart/drawings/frame";
import { defaultObjectStyle } from "../../chart/drawings/objects";
import { toolOf } from "../../chart/drawings/tools";
import type { ScreenPoint } from "../../chart/drawings/types";
import { formatBarTime, formatKstClock, isIntraday } from "../../chart/time";
import type { WindowId } from "../../layout/kinds";
import { shortcutOf, shortcutPreferringAlt, toolActionId } from "../../lib/hotkeys";
import { CALENDAR_PERIODS, MINUTE_PERIODS, PERIOD_LABEL } from "../../lib/symbol";
import { useDrawingSession } from "../../stores/drawingSession";
import { useJumpBadgeStore } from "../../stores/jumpBadge";
import { chartWindows, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { type TickReplayStart, useTickReplayStore } from "../../stores/tickReplay";
import { currentActionKeys, useUiStore } from "../../stores/ui";
import { activeWatchlist, useWatchlistStore } from "../../stores/watchlist";
import { kstDateOf } from "../book-replay/replay";
import { controllerFor } from "../grid/controllers";
import { CalendarIcon, CameraIcon, ClockIcon, CopyIcon, DRAWING_ICONS, Icon, PlusIcon } from "../icons";
import { jumpCellToDate } from "../jump/jumpDateAction";
import { jumpToBar } from "../jump/jumpToBar";
import type { MenuItem } from "../menu/Menu";
import { formatShortDay } from "../replay-core/replayModel";
import { canCopyImage, saveSnapshot } from "../snapshot/saveSnapshot";
import { secondOfDay } from "../trades/tape";
import { symbolMembershipHint } from "../watch/WatchGroupPickerMenu";

export interface TickReplayMenuContext {
  readonly days: ReadonlySet<string>;
  readonly pending: boolean;
}

const action = (label: string, onSelect: () => void): MenuItem => ({ kind: "action", label, onSelect });
const glyph = (path: string) => createElement(Icon, { path, size: 14 });
const nowSeconds = (): number => Math.floor(Date.now() / 1000);

function pastViewItems(
  surface: DrawingSurface,
  period: Period,
  barTime: number | null,
): MenuItem[] {
  if ((period !== "D" && !isIntraday(period)) || barTime === null) return [];
  if (controllerFor(surface.cellId)?.isTickReplayActive() || surface.host.el?.dataset.tickReplay === "active") return [];
  const date = barKstDate(barTime);
  const today = barKstDate(nowSeconds());
  const inPastView = useJumpBadgeStore.getState().byCell[surface.cellId] !== undefined;
  const lastLiveBar = !inPastView ? surface.host.bars().at(-1) : undefined;
  const lastLiveDate = lastLiveBar ? barKstDate(lastLiveBar.t) : null;
  const isTodayDate = date >= today;
  const isLatestLiveDay = lastLiveDate !== null && date >= lastLiveDate;
  const disabled = isTodayDate || isLatestLiveDay;
  return [
    {
      kind: "action",
      label: `이 날로 과거 보기 · ${date}`,
      icon: createElement(CalendarIcon, { size: 14 }),
      disabled,
      disabledReason: isTodayDate ? "오늘 봉" : isLatestLiveDay ? "마지막 실시간 봉" : undefined,
      onSelect: () => void jumpCellToDate(surface.cellId, date),
    },
  ];
}

function startTickReplay(cellId: WindowId, symbol: SymbolCode, date: string, start: TickReplayStart): void {
  const link = useLayoutStore.getState().layout.windows.find((w) => w.id === cellId)?.link ?? null;
  useTickReplayStore.getState().start({
    cellId,
    symbol,
    link,
    date,
    start,
    autoPlay: true,
  });
}

function tickReplayItems(
  surface: DrawingSurface,
  symbol: SymbolCode,
  pointT: number | null,
  tickReplay: TickReplayMenuContext | null,
): MenuItem[] {
  if (tickReplay === null || pointT === null) return [];
  const date = kstDateOf(pointT);
  const hasData = tickReplay.days.has(date);
  const disabledReason = !hasData ? (tickReplay.pending ? "수집 여부 확인 중" : "수집 데이터 없음") : undefined;
  return [
    {
      kind: "action",
      label: "이 시각부터 틱 복기",
      icon: createElement(ClockIcon, { size: 14 }),
      hint: formatKstClock(pointT),
      disabled: !hasData,
      disabledReason,
      onSelect: () => startTickReplay(surface.cellId, symbol, date, { kind: "atSec", sec: secondOfDay(pointT) }),
    },
    {
      kind: "action",
      label: "이 날 처음부터 틱 복기",
      icon: createElement(ClockIcon, { size: 14 }),
      hint: formatShortDay(date),
      disabled: !hasData,
      disabledReason,
      onSelect: () => startTickReplay(surface.cellId, symbol, date, { kind: "dayStart" }),
    },
  ];
}

function jumpItems(surface: DrawingSurface): MenuItem[] {
  const anchor = controllerFor(surface.cellId)?.jumpAnchor();
  if (!anchor) return [];
  const charts = chartWindows(useLayoutStore.getState().layout);
  const targets = jumpTargets(charts, surface.cellId, anchor.period);
  if (targets.length === 0) return [];
  const keys = currentActionKeys();
  const suffix = anchor.label.startsWith("바로가기 · ") ? anchor.label.slice("바로가기 · ".length) : anchor.date;
  const singleTarget = targets.length === 1 ? charts.find((chart) => chart.id === targets[0]) : undefined;
  const label = singleTarget
    ? `${PERIOD_LABEL[singleTarget.period]}봉 차트로 이동 · ${suffix}`
    : `짧은 주기 차트로 이동 · ${suffix}`;
  return [{
    kind: "action",
    label,
    icon: glyph("M4 12h13M12 6l6 6-6 6M21 5v14"),
    hint: shortcutOf(keys, "jump"),
    onSelect: () => void jumpToBar(surface.cellId),
  }];
}

function chartItems(
  surface: DrawingSurface,
  at: ScreenPoint,
  tickReplay: TickReplayMenuContext | null,
  onOpenWatchPicker?: () => void,
): MenuItem[] {
  const view = surface.host.view(); const point = surface.pointAt(at);
  if (!view || !point) return [];
  const keys = currentActionKeys();
  const toast = useSelectionStore.getState().showToast;
  const lists = useWatchlistStore.getState().lists;
  const watchlist = activeWatchlist(lists, useUiStore.getState().prefs.activeWatchlistId);
  const openGroupPicker = watchlist.groups.length > 1 && onOpenWatchPicker !== undefined;
  const watchAction: MenuItem = openGroupPicker
    ? {
      kind: "action",
      label: "관심종목에 넣기",
      icon: createElement(PlusIcon),
      hint: symbolMembershipHint(lists, watchlist.id, view.symbol),
      keepOpen: true,
      onSelect: onOpenWatchPicker,
    }
    : {
      kind: "action",
      label: "관심종목에 넣기",
      icon: createElement(PlusIcon),
      disabled: watchlist.symbols.includes(view.symbol),
      onSelect: () => {
        useWatchlistStore.getState().add(watchlist.id, view.symbol);
        toast(`${watchlist.name}에 넣었습니다`);
      },
    };
  const barTime = surface.barTimeAt(at);
  const timeActions: MenuItem[] = [
    ...pastViewItems(surface, view.period, barTime),
    ...tickReplayItems(surface, view.symbol, barTime, tickReplay),
    ...jumpItems(surface),
  ];
  return [
    { kind: "heading", label: [point.target.format(point.price), ...(point.t === null ? [] : [formatBarTime(point.t, view.period)])].join(" · ") },
    { kind: "action", label: point.target.key === "price" ? "이 가격에 수평선" : "이 값에 수평선", icon: glyph(DRAWING_ICONS.hline), hint: shortcutPreferringAlt(keys, toolActionId("hline")), onSelect: () => surface.placeHorizontalLine(at) },
    watchAction,
    ...(timeActions.length > 0 ? [{ kind: "separator" as const }, { kind: "heading" as const, label: "시점 · 복기" }, ...timeActions] : []),
    { kind: "separator" },
    { kind: "heading", label: "이미지" },
    ...(canCopyImage() ? [{ kind: "action" as const, label: "차트 이미지 복사", icon: createElement(CopyIcon, { size: 14 }), hint: shortcutOf(keys, "snapshotCopy"), onSelect: () => void saveSnapshot(surface.cellId, "copy") }] : []),
    { kind: "action", label: "차트 이미지 내려받기", icon: createElement(CameraIcon, { size: 14 }), hint: shortcutOf(keys, "snapshotDownload"), onSelect: () => void saveSnapshot(surface.cellId, "download") },
  ];
}

export function drawingMenu(
  surface: DrawingSurface,
  empty = false,
  at: ScreenPoint | null = null,
  more = false,
  toggleMore: () => void = () => {},
  tickReplay: TickReplayMenuContext | null = null,
  onOpenWatchPicker?: () => void,
): MenuItem[] {
  const session = useDrawingSession.getState(); const prefs = useUiStore.getState().prefs.drawing;
  const selected = surface.selected();
  if (empty) {
    const view = surface.host.view(); const symbol = view?.symbol;
    const layoutId = useLayoutStore.getState().layout.id;
    const all = symbol ? surface.sync.drawings(symbol) : [];
    const here = view ? all.filter((d) => inScope(d.scope, layoutId, surface.cellId) && (d.periods === null || d.periods.includes(view.period))) : [];
    const removable = here.filter((d) => !d.locked && !prefs.lockAll);
    const periodLabel = view ? `${PERIOD_LABEL[view.period]}봉` : "이 주기";
    const chartSection = at ? chartItems(surface, at, tickReplay, onOpenWatchPicker) : [];
    const showDrawings = here.length > 0 || all.length > 0 || prefs.hideAll || prefs.lockAll || Boolean(session.clip);
    const drawingSection: MenuItem[] = showDrawings ? [
      ...(chartSection.length > 0 ? [{ kind: "separator" as const }] : []),
      { kind: "heading", label: here.length === all.length ? `드로잉 ${here.length}개` : `드로잉 ${here.length}개 · 모든 봉 주기 ${all.length}개` },
      ...(session.clip ? [action("붙여넣기", () => surface.paste())] : []),
      { kind: "check", label: "모든 드로잉 숨기기", checked: prefs.hideAll, onSelect: () => useUiStore.getState().setDrawingPrefs({ hideAll: !useUiStore.getState().prefs.drawing.hideAll }) },
      { kind: "check", label: "모든 드로잉 잠그기", checked: prefs.lockAll, onSelect: () => useUiStore.getState().setDrawingPrefs({ lockAll: !useUiStore.getState().prefs.drawing.lockAll }) },
      { kind: "action", label: `${periodLabel} 드로잉 모두 지우기…`, icon: glyph(DRAWING_ICONS.trash), danger: true, disabled: removable.length === 0, onSelect: () => surface.sync.commitWithUndo(surface.cellId, removable.map((before) => ({ kind: "delete", before })), `드로잉 ${removable.length}개를 지웠습니다`) },
    ] : [];
    return [...chartSection, ...drawingSection];
  }
  const first = selected[0]; if (!first) return [];
  const locked = selected.every((d) => d.locked);
  const periods = (p: Period[] | null) => surface.updateSelected((d) => ({ ...d, periods: p }));
  return [
    action("세부 설정…", () => surface.openEditor(first.id)), action("복사", () => surface.copy()), action("복제", () => surface.clone()),
    ...(toolOf(first.tool)?.text ? [action("글자 고치기…", () => surface.openEditor(first.id, "text"))] : []),
    { kind: "separator" }, action(locked ? "잠금 풀기" : "잠금", () => surface.updateSelected((d) => ({ ...d, locked: !locked }))),
    { kind: "check", label: "순서·보이는 봉 주기", checked: more, onSelect: toggleMore },
    ...(more ? [
      { kind: "heading" as const, label: "순서" },
      ...([ ["맨 앞으로", "front"], ["앞으로", "forward"], ["뒤로", "backward"], ["맨 뒤로", "back"] ] as const).map(([label, direction]) => action(label, () => surface.reorder(first.id, direction))),
      { kind: "heading" as const, label: "보이는 봉 주기" }, action("모든 봉 주기", () => periods(null)),
      action("분봉만", () => periods([...MINUTE_PERIODS])), action("일 이상만", () => periods([...CALENDAR_PERIODS])),
      action("지금 봉 주기만", () => periods([surface.host.view()?.period ?? "D"])),
    ] : []),
    { kind: "separator" }, action("기본 스타일로", () => surface.updateSelected((d) => ({ ...d, style: defaultObjectStyle(d) }))),
    { kind: "action", label: "지우기", icon: glyph(DRAWING_ICONS.trash), danger: true, onSelect: () => surface.remove(true) },
  ];
}
