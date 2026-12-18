import { type RefObject, useId, useLayoutEffect, useRef, useState } from "react";
import { surfaceFor } from "../../chart/drawings/DrawingSurface";
import { isPastViewPeriod } from "../../chart/jumpBadge";
import type { WindowId } from "../../layout/kinds";
import { useJumpBadge, useJumpBadgeStore, useJumpCalendarOpen } from "../../stores/jumpBadge";
import { bookReplayAvailable, useBookReplayAccess } from "../../api/bookReplay";
import { useSymbolInfo } from "../../api/queries";
import { isIndexCode, isMinutePeriod } from "../../lib/symbol";
import { useCell, useLayoutStore } from "../../stores/layout";
import { isReplayPlaying, useReplayStore } from "../../stores/replay";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import { useChartSettingsModified } from "../chart-settings/ChartSettingsDialog";
import { ClockIcon, MoreIcon } from "../../ui/icons";
import { Popover } from "../../ui/Popover";
import { PopoverFrame } from "../overlay/PopoverFrame";
import { closeReplay } from "../book-replay/useWindowReplayActions";
import { replayBlockedGroupSymbol, replayBlockedReason, scopeKeyOfChart } from "../tick-replay/scope";
import { useSimilarWindowForCell } from "../similar/linkedSimilar";
import { SimilarChartHeadTools } from "../similar/SimilarChartHeadTools";
import { resolveChartHeadLayout } from "./chartHeadLayout";
import { CellJumpCalendar, ChartJumpChip } from "./ChartJumpChip";
import { ChartPeriodPicker } from "./ChartPeriodPicker";
import { ChartSettingsButton } from "./ChartSettingsButton";

function useWindowWidth(probe: RefObject<HTMLElement | null>): number | null {
  const [width, setWidth] = useState<number | null>(null);
  useLayoutEffect(() => {
    const box =
      probe.current?.closest<HTMLElement>(".window-frame, .dock-group")
      ?? probe.current?.closest<HTMLElement>(".window-surface");
    if (!box) return;
    const read = () => {
      const measured = Math.round(box.getBoundingClientRect().width) || box.offsetWidth || box.clientWidth;
      setWidth(measured > 0 ? measured : null);
    };
    read();
    const observer = new ResizeObserver(read);
    observer.observe(box);
    return () => observer.disconnect();
  }, [probe]);
  return width;
}

function ChartReplayToggle({ cellId, variant, available }: { cellId: WindowId; variant: "dock" | "window"; available: boolean }) {
  const cell = useCell(cellId);
  const key = useLayoutStore((s) => scopeKeyOfChart(s.layout, cellId));
  const barCellId = useReplayStore((s) => s.replays.get(key)?.barCellId ?? null);
  const playing = useReplayStore((s) => {
    const replay = s.replays.get(key);
    return replay?.barCellId === cellId && isReplayPlaying(replay);
  });
  const blockedGroupCode = useLayoutStore((s) => replayBlockedGroupSymbol(s.layout, cellId, s.groupSymbols, s.lockedWindows));
  const blockedGroupInfo = useSymbolInfo(available ? blockedGroupCode : null);
  if (!available) return null;
  const blockedReason = blockedGroupCode === null ? null : replayBlockedReason(blockedGroupInfo.data?.name ?? blockedGroupCode);
  const barHere = barCellId === cellId;
  const toggle = () => {
    const store = useReplayStore.getState();
    if (barHere) {
      closeReplay(key);
      return;
    }
    if (barCellId === null) store.open(key, cellId, cell.symbol);
    else store.moveBar(key, cellId);
    store.touch(key);
    useSelectionStore.getState().setActiveCell(cellId);
  };
  const title = blockedReason ?? (barHere ? "호가 복기 끄기" : barCellId === null ? "호가 복기 켜기" : "호가 복기 막대를 이 차트로 옮기기");
  return (
    <button
      type="button"
      className={variant === "dock" ? "dock-chart-settings phone:hidden" : "window-action window-chart-settings phone:hidden"}
      data-testid="chart-replay-toggle"
      data-clock-spin={blockedReason === null && barHere ? (playing ? "playing" : "active") : undefined}
      aria-label="호가 복기"
      aria-pressed={blockedReason === null ? barHere : undefined}
      aria-disabled={blockedReason === null ? undefined : "true"}
      title={title}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        if (blockedReason !== null) {
          useSelectionStore.getState().showToast(blockedReason);
          return;
        }
        toggle();
        if (event.detail > 0) event.currentTarget.blur();
      }}
    >
      <ClockIcon size={14} />
    </button>
  );
}

function DrawingToggleButton({ cellId }: { readonly cellId: WindowId }) {
  const hidden = useUiStore((s) => s.prefs.drawing.toolbarHidden);
  return (
    <button
      type="button"
      className="chart-draw-toggle phone:hidden"
      data-testid="chart-drawing-toggle"
      aria-pressed={!hidden}
      title={hidden ? "그리기 도구 보이기" : "그리기 도구 숨기기"}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        useUiStore.getState().setDrawingPrefs({ toolbarHidden: !hidden });
        if (event.detail > 0) event.currentTarget.blur();
        else if (hidden) surfaceFor(cellId)?.focus();
      }}
    >
      그리기
    </button>
  );
}

export function ChartHeadTools({ cellId, variant }: { cellId: WindowId; variant: "dock" | "window" }) {
  const root = useRef<HTMLSpanElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  const listId = useId();
  const cell = useCell(cellId);
  const settingsModified = useChartSettingsModified(cell);
  const pastView = useJumpBadge(cellId) !== null;
  const calendarOpen = useJumpCalendarOpen(cellId);
  const closeCalendar = useJumpBadgeStore((s) => s.closeCalendar);
  const hasSimilar = useSimilarWindowForCell(cellId) !== null;
  const hasReplay = bookReplayAvailable(useBookReplayAccess()) && isMinutePeriod(cell.period) && !isIndexCode(cell.symbol);
  const width = useWindowWidth(root);
  const [open, setOpen] = useState(false);
  const layout = resolveChartHeadLayout({
    width,
    variant,
    pastView,
    hasPastViewAction: isPastViewPeriod(cell.period),
    hasSimilar,
    hasReplay,
  });
  const foldExtras = layout.tools === "more-keep-jump";
  const folded = layout.tools !== "inline";
  if (!folded && open) setOpen(false);
  const tools = (
    <>
      <DrawingToggleButton cellId={cellId} />
      <SimilarChartHeadTools cellId={cellId} />
      <ChartReplayToggle cellId={cellId} variant={variant} available={hasReplay} />
      {!foldExtras && <ChartJumpChip cellId={cellId} variant={variant} />}
      <ChartSettingsButton cellId={cellId} variant={variant} />
    </>
  );
  return (
    <span ref={root} className="head-tools">
      <ChartPeriodPicker cellId={cellId} display={layout.period} />
      {!folded ? tools : (
        <>
          {foldExtras && <ChartJumpChip cellId={cellId} variant={variant} />}
          <button
            ref={more}
            type="button"
            className={variant === "dock" ? "dock-head-more head-more phone:hidden" : "window-action head-more phone:hidden"}
            data-testid="chart-head-more"
            data-modified={settingsModified ? "true" : undefined}
            aria-label="차트 도구"
            title="창이 좁아 접은 차트 도구"
            aria-haspopup="true"
            aria-expanded={open || (!foldExtras && calendarOpen)}
            aria-controls={open ? listId : undefined}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={() => (!foldExtras && calendarOpen && !open ? closeCalendar() : setOpen(!open))}
          >
            <MoreIcon size={14} />
            <span aria-hidden="true" className="dock-chart-settings-dot" />
          </button>
          {open ? (
            <Popover
              id={listId}
              anchor={more}
              placement="bottom"
              role="group"
              aria-label="차트 도구"
              className="head-tools-list"
              data-testid="chart-head-tools"
              onPointerDown={(event) => event.stopPropagation()}
              onClose={() => setOpen(false)}
            >
              <PopoverFrame head={{ title: "차트 도구" }}>
                <div className="head-tools-row">{tools}</div>
              </PopoverFrame>
            </Popover>
          ) : !foldExtras && calendarOpen && <CellJumpCalendar cellId={cellId} anchor={more} selectedDate={null} />}
        </>
      )}
    </span>
  );
}
