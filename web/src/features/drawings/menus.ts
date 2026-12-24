import { createElement } from "react";
import type { Period } from "../../api/generated/Period";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { jumpAnchor, kstDateOf as barKstDate, jumpTargets } from "../../chart/barJump";
import type { DrawingSurface } from "../../chart/drawings/DrawingSurface";
import { inScope } from "../../chart/drawings/frame";
import { defaultObjectStyle } from "../../chart/drawings/objects";
import { toolOf } from "../../chart/drawings/tools";
import type { ScreenPoint } from "../../chart/drawings/types";
import { formatBarTime, formatKstClock, isIntraday } from "../../lib/time";
import type { WindowId } from "../../layout/kinds";
import { shortcutOf, shortcutPreferringAlt, toolActionId } from "../../lib/hotkeys";
import { CALENDAR_PERIODS, MINUTE_PERIODS, periodBarLabel } from "../../lib/symbol";
import { useDrawingSession } from "../../stores/drawingSession";
import { useJumpBadgeStore } from "../../stores/jumpBadge";
import { chartWindows, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { type TickReplayStart, useReplayStore } from "../../stores/replay";
import { currentActionKeys, useUiStore } from "../../stores/ui";
import { useWatchlistStore } from "../../stores/watchlist";
import { kstDateOf } from "../book-replay/replay";
import { controllerFor } from "../grid/controllers";
import { DRAWING_ICONS, Icon } from "../../ui/icons";
import { jumpCellToDate } from "../jump/jumpDateAction";
import { isPhoneSurface } from "../surface/surfacePort";
import { replayBlockedGroupSymbol, replayBlockedReason, resolveChartScopeKey } from "../tick-replay/scope";
import { jumpToAnchor } from "../jump/jumpToBar";
import type { MenuFrame, MenuItem } from "../menu/Menu";
import { formatShortDay } from "../../replay/replayModel";
import { canCopyImage, saveSnapshot } from "../snapshot/saveSnapshot";
import { secondOfDay } from "../../feed/tradeTape";
import { symbolMembershipHint } from "../watch/WatchGroupPickerMenu";
import { isVisitor } from "../../stores/persist";
import { passVisitorGate } from "../../stores/visitorGate";

export interface TickReplayMenuContext {
  readonly days: ReadonlySet<string>;
  readonly pending: boolean;
  readonly blockedGroupName?: string | null;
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
      disabled,
      disabledReason: isTodayDate ? "오늘 봉" : isLatestLiveDay ? "마지막 실시간 봉" : undefined,
      onSelect: () => void jumpCellToDate(surface.cellId, date),
    },
  ];
}

function startTickReplay(cellId: WindowId, symbol: SymbolCode, date: string, start: TickReplayStart): void {
  const { layout, groupSymbols, lockedWindows } = useLayoutStore.getState();
  const key = resolveChartScopeKey(layout, cellId, groupSymbols, lockedWindows, isPhoneSurface());
  if (key === null) return;
  const store = useReplayStore.getState();
  if (store.replays.get(key)?.symbol !== symbol) store.close(key);
  if (useReplayStore.getState().replays.has(key)) useReplayStore.getState().moveBar(key, cellId);
  else useReplayStore.getState().open(key, cellId, symbol);
  useReplayStore.getState().startTick(key, { date, start, autoPlay: true });
  useSelectionStore.getState().setActiveCell(cellId);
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
  const { layout, groupSymbols, lockedWindows } = useLayoutStore.getState();
  const blockedCode = isPhoneSurface() ? null : replayBlockedGroupSymbol(layout, surface.cellId, groupSymbols, lockedWindows);
  const blockedReason = blockedCode === null ? null : replayBlockedReason(tickReplay.blockedGroupName ?? blockedCode);
  const disabled = blockedReason !== null || !hasData;
  const disabledReason = blockedReason ?? (!hasData ? (tickReplay.pending ? "자료 확인 중" : "데이터 없음") : undefined);
  return [
    {
      kind: "action",
      label: "이 시각부터 틱 복기",
      hint: formatKstClock(pointT),
      disabled,
      disabledReason,
      onSelect: () => startTickReplay(surface.cellId, symbol, date, { kind: "atSec", sec: secondOfDay(pointT) }),
    },
    {
      kind: "action",
      label: "이 날 처음부터 틱 복기",
      hint: formatShortDay(date),
      disabled,
      disabledReason,
      onSelect: () => startTickReplay(surface.cellId, symbol, date, { kind: "dayStart" }),
    },
  ];
}

function jumpTargetName(periods: readonly Period[]): string {
  if (periods.every(isIntraday)) return "분봉";
  const [first, ...others] = new Set(periods);
  return first !== undefined && others.length === 0 ? periodBarLabel(first) : "짧은 주기 ";
}

function jumpItems(surface: DrawingSurface, period: Period, barTime: number | null): MenuItem[] {
  const anchor = jumpAnchor(barTime === null ? null : { t: barTime }, period);
  if (!anchor) return [];
  const charts = chartWindows(useLayoutStore.getState().layout);
  const targets = jumpTargets(charts, surface.cellId, anchor.period);
  if (targets.length === 0) return [];
  const periods = charts.filter((chart) => targets.includes(chart.id)).map((chart) => chart.period);
  return [{
    kind: "action",
    label: `${jumpTargetName(periods)}차트에서 보기 · ${anchor.label}`,
    onSelect: () => void jumpToAnchor(surface.cellId, anchor),
  }];
}

function chartPointHeading(view: NonNullable<ReturnType<DrawingSurface["host"]["view"]>>, point: NonNullable<ReturnType<DrawingSurface["pointAt"]>>): { readonly title: string; readonly aside?: string } {
  const title = point.target.format(point.price);
  return point.t === null ? { title } : { title, aside: formatBarTime(point.t, view.period) };
}

function chartItems(
  surface: DrawingSurface,
  at: ScreenPoint,
  tickReplay: TickReplayMenuContext | null,
  onOpenWatchPicker: () => void,
): MenuItem[] {
  const view = surface.host.view(); const point = surface.pointAt(at);
  if (!view || !point) return [];
  const keys = currentActionKeys();
  const watchAction: MenuItem = {
    kind: "action",
    label: "관심종목에 넣기",
    hint: symbolMembershipHint(useWatchlistStore.getState().lists, view.symbol),
    keepOpen: !isVisitor(),
    onSelect: () => {
      if (passVisitorGate("watchlist")) onOpenWatchPicker();
    },
  };
  const pointHeading = chartPointHeading(view, point);
  const barTime = surface.barTimeAt(at);
  const timeActions: MenuItem[] = [
    ...pastViewItems(surface, view.period, barTime),
    ...tickReplayItems(surface, view.symbol, barTime, tickReplay),
    ...jumpItems(surface, view.period, barTime),
  ];
  return [
    { kind: "heading", label: [pointHeading.title, ...(pointHeading.aside === undefined ? [] : [pointHeading.aside])].join(" · ") },
    { kind: "action", label: point.target.key === "price" ? "이 가격에 수평선" : "이 값에 수평선", hint: shortcutPreferringAlt(keys, toolActionId("hline")), onSelect: () => {
      if (passVisitorGate("drawing")) surface.placeHorizontalLine(at);
    } },
    watchAction,
    ...(timeActions.length > 0 ? [{ kind: "separator" as const }, ...timeActions] : []),
    { kind: "separator" },
    ...(canCopyImage() ? [{ kind: "action" as const, label: "차트 이미지 복사", hint: shortcutOf(keys, "snapshotCopy"), onSelect: () => void saveSnapshot(surface.cellId, "copy") }] : []),
    { kind: "action", label: "차트 이미지 내려받기", hint: shortcutOf(keys, "snapshotDownload"), onSelect: () => void saveSnapshot(surface.cellId, "download") },
  ];
}

export function emptyAreaMenu(
  surface: DrawingSurface,
  at: ScreenPoint | null = null,
  tickReplay: TickReplayMenuContext | null = null,
  onOpenWatchPicker: () => void = () => {},
): MenuItem[] {
  const session = useDrawingSession.getState(); const prefs = useUiStore.getState().prefs.drawing;
  const view = surface.host.view(); const symbol = view?.symbol;
  const layoutId = useLayoutStore.getState().layout.id;
  const all = symbol ? surface.sync.drawings(symbol) : [];
  const here = view ? all.filter((d) => inScope(d.scope, layoutId, surface.cellId) && (d.periods === null || d.periods.includes(view.period))) : [];
  const removable = here.filter((d) => !d.locked && !prefs.lockAll);
  const periodLabel = view ? periodBarLabel(view.period) : "이 주기";
  const chartSection = at ? chartItems(surface, at, tickReplay, onOpenWatchPicker) : [];
  const showDrawings = here.length > 0 || all.length > 0 || prefs.hideAll || prefs.lockAll || Boolean(session.clip);
  const drawingSection: MenuItem[] = showDrawings ? [
    ...(chartSection.length > 0 ? [{ kind: "separator" as const }] : []),
    { kind: "heading", label: here.length === all.length ? `드로잉 ${here.length}개` : `드로잉 ${here.length}개 · 모든 봉 주기 ${all.length}개` },
    ...(session.clip ? [action("붙여넣기", () => surface.paste())] : []),
    { kind: "check", label: "모든 드로잉 숨기기", checked: prefs.hideAll, onSelect: () => useUiStore.getState().setDrawingPrefs({ hideAll: !useUiStore.getState().prefs.drawing.hideAll }) },
    { kind: "check", label: "모든 드로잉 잠그기", checked: prefs.lockAll, onSelect: () => useUiStore.getState().setDrawingPrefs({ lockAll: !useUiStore.getState().prefs.drawing.lockAll }) },
    { kind: "action", label: `${periodLabel} 드로잉 모두 지우기…`, danger: true, disabled: removable.length === 0, onSelect: () => surface.sync.commitWithUndo(surface.cellId, removable.map((before) => ({ kind: "delete", before })), `드로잉 ${removable.length}개를 지웠습니다`) },
  ] : [];
  return [...chartSection, ...drawingSection];
}

export interface FramedMenu {
  readonly frame: MenuFrame | null;
  readonly items: MenuItem[];
}

export function framedEmptyAreaMenu(
  surface: DrawingSurface,
  at: ScreenPoint | null,
  tickReplay: TickReplayMenuContext | null,
  onOpenWatchPicker: () => void,
): FramedMenu {
  const items = emptyAreaMenu(surface, at, tickReplay, onOpenWatchPicker);
  const view = surface.host.view();
  const point = at === null ? null : surface.pointAt(at);
  if (!view || !point || items[0]?.kind !== "heading") return { frame: null, items };
  return { frame: chartPointHeading(view, point), items: items.slice(1) };
}

export function drawingMenu(
  surface: DrawingSurface,
  more = false,
  toggleMore: () => void = () => {},
): MenuItem[] {
  const selected = surface.selected();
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
