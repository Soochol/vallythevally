import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { Watchlist } from "../../api/generated/Watchlist";
import { useSymbolInfos } from "../../api/queries";
import type { WindowId } from "../../layout/kinds";
import { direction, formatPercent } from "../../lib/format";
import { formatClockMinute } from "../../lib/marketSession";
import { reducesMotion } from "../../lib/motion";
import { isBlankMemo, rowKey, type WatchRowRef } from "../../lib/watchlist";
import { useWatchQuotes } from "../../stores/watchQuote";
import { PlayIcon } from "../../ui/icons";
import { useElementSize } from "../heatmap-page/useElementSize";
import { DIRECTION_TEXT } from "../list/listRow";
import { SymbolMark } from "../list/SymbolMark";
import { prepareCanvas } from "../market-page/river/riverCanvas";
import { useThemeName } from "../market-page/river/useThemeName";
import { WatchDayContext } from "./dayContext";
import { dayPoints, rateAt, smoothed } from "./dayLine";
import { memoTitle } from "./MemoRow";
import { openWatchSymbol } from "./openWatchSymbol";
import { drawOverlay, readOverlayInks } from "./overlayCanvas";
import { nearestStrand, overlayPlot, plotX, plotY, type Strand, strandLabels } from "./overlayModel";
import { useBookOpeningQuotes } from "./useOpeningQuote";
import type { ActiveRowStore, RowPreviewStore } from "./watchKeys";

const REPLAY_MS = 8_000;
const REPLAY_FROM = 0.02;

interface WatchOverlayProps {
  readonly list: Watchlist;
  readonly groupId: string | null;
  readonly sender: WindowId;
  readonly activeRow: ActiveRowStore;
  readonly selection: RowPreviewStore;
  readonly onPickGroup: (groupId: string | null) => void;
  readonly onOpenMenu: (listId: string, row: WatchRowRef, name: string, x: number, y: number, trigger: HTMLElement | null) => void;
}

function useReplay(): { readonly share: number; readonly playing: boolean; start(): void } {
  const [share, setShare] = useState<number | null>(null);
  const playing = share !== null;
  useEffect(() => {
    if (!playing) return;
    const startedAt = performance.now();
    let frame = 0;
    const step = (now: number) => {
      const next = REPLAY_FROM + ((now - startedAt) / REPLAY_MS) * (1 - REPLAY_FROM);
      if (next >= 1) return setShare(null);
      setShare(next);
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [playing]);
  return { share: share ?? 1, playing, start: () => setShare(REPLAY_FROM) };
}

function useSelectedCode(activeRow: ActiveRowStore, rows: readonly WatchRowRef[]): SymbolCode | null {
  const subscribe = useMemo(() => (listener: () => void) => {
    const stops = rows.map((row) => activeRow.subscribe(row.code, rowKey(row), listener));
    return () => stops.forEach((stop) => stop());
  }, [activeRow, rows]);
  return useSyncExternalStore(subscribe, () => rows.find((row) => activeRow.isActive(row.code, rowKey(row)))?.code ?? null);
}

export function WatchOverlay({ list, groupId, sender, activeRow, selection, onPickGroup, onOpenMenu }: WatchOverlayProps) {
  const day = useContext(WatchDayContext);
  const memos = useMemo(() => list.groups.filter((group) => !isBlankMemo(group) && group.symbols.length > 0), [list.groups]);
  const filter = memos.find((group) => group.id === groupId) ?? null;
  const rows = useMemo<readonly WatchRowRef[]>(() => {
    const seen = new Set<SymbolCode>();
    return (filter === null ? list.groups : [filter, ...list.groups]).flatMap((group) =>
      group.symbols.flatMap((code) => (seen.has(code) ? [] : (seen.add(code), [{ code, groupId: group.id }]))),
    );
  }, [list.groups, filter]);
  const codes = useMemo(() => rows.map((row) => row.code), [rows]);
  const quotes = useWatchQuotes(codes);
  const quoteOf = useBookOpeningQuotes(codes);
  const infos = useSymbolInfos(codes);
  const infoOf = useMemo(() => new Map(infos.map((info) => [info.code, info])), [infos]);
  const strands = useMemo<readonly Strand[]>(
    () => codes.flatMap((code) => {
      const line = day.lines.get(code);
      if (line === undefined) return [];
      return [{ code, points: smoothed(dayPoints(line, day, quoteOf(code)?.changeRate ?? null)), shownInFilter: filter === null || filter.symbols.includes(code) }];
    }),
    [codes, day, quoteOf, quotes, filter],
  );

  const plotRef = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const { w, h } = useElementSize(plotRef);
  const theme = useThemeName();
  const replay = useReplay();
  const [hover, setHover] = useState<{ readonly code: SymbolCode | null; readonly share: number | null }>({ code: null, share: null });
  const selected = useSelectedCode(activeRow, rows);
  const plot = useMemo(() => overlayPlot(strands, w, h), [strands, w, h]);
  const { labels, height: labelHeight } = useMemo(() => strandLabels(strands, plot, replay.share), [strands, plot, replay.share]);
  const guide = replay.playing ? null : hover.share;
  const pointed = strands.some(({ code, shownInFilter }) => code === hover.code && shownInFilter) ? hover.code : null;

  useLayoutEffect(() => {
    if (canvas.current === null || w === 0 || h === 0) return;
    const context = prepareCanvas(canvas.current, w, h, 1);
    if (context === null) return;
    drawOverlay(context, { plot, strands, labels, labelHeight, share: replay.share, pointed, selected, guide }, readOverlayInks(canvas.current));
  }, [w, h, theme, plot, strands, labels, labelHeight, replay.share, pointed, selected, guide]);

  const pointedPoints = strands.find(({ code }) => code === pointed)?.points;
  const pointedRate = pointedPoints === undefined || guide === null ? null : rateAt(pointedPoints, guide);
  const clock = (share: number) => formatClockMinute(Math.round(day.from + share * (day.to - day.from)));

  const point = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "touch") return;
    const label = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-strand]") : null;
    if (label) return setHover({ code: label.dataset.strand!, share: null });
    const box = event.currentTarget.getBoundingClientRect();
    const share = (event.clientX - box.left - plot.left) / (plot.right - plot.left);
    if (share < 0 || share > 1) return setHover({ code: null, share: null });
    setHover({ code: nearestStrand(strands, plot, share, event.clientY - box.top), share });
  };

  return (
    <div className="watch-overlay" data-testid="watch-overlay">
      {memos.length > 0 && (
        <div className="watch-overlay-groups" role="group" aria-label="겹쳐 볼 묶음">
          <button type="button" aria-pressed={filter === null} onClick={() => onPickGroup(null)}>전체</button>
          {memos.map((memo) => (
            <button key={memo.id} type="button" aria-pressed={filter?.id === memo.id} onClick={() => onPickGroup(memo.id)}>{memo.name || memoTitle(memo)}</button>
          ))}
        </div>
      )}
      <div ref={plotRef} className="watch-overlay-plot" onPointerMove={point} onPointerLeave={() => setHover({ code: null, share: null })}>
        <canvas ref={canvas} aria-hidden="true" />
        {strands.length === 0 && <p className="watch-overlay-empty">오늘의 선이 아직 없습니다</p>}
        {labels.map(({ code, rate, top }) => {
          const row = rows.find((each) => each.code === code)!;
          const info = infoOf.get(code);
          const name = info?.name ?? code;
          return (
            <button
              key={code}
              type="button"
              className="watch-strand"
              data-strand={code}
              data-pointed={pointed === code ? "" : undefined}
              data-dimmed={pointed !== null && pointed !== code ? "" : undefined}
              data-active={selected === code ? "" : undefined}
              style={{ width: plot.labelWidth, height: labelHeight, transform: `translateY(${top}px)` }}
              onFocus={() => setHover({ code, share: null })}
              onClick={() => openWatchSymbol(sender, row, info ?? { code }, selection)}
              onContextMenu={(event) => {
                event.preventDefault();
                event.stopPropagation();
                onOpenMenu(list.id, row, name, event.clientX, event.clientY, event.currentTarget);
              }}
            >
              <SymbolMark code={code} name={name} size="option" />
              <span className="watch-strand-name">{name}</span>
              <span className={`watch-strand-rate ${DIRECTION_TEXT[direction(rate)]}`}>{formatPercent(rate)}</span>
            </button>
          );
        })}
        {guide !== null && (
          <span
            className="watch-overlay-readout"
            style={{ left: plotX(plot, guide), top: pointedRate === null ? plot.height - 30 : Math.max(4, plotY(plot, pointedRate) - 38) }}
            aria-hidden="true"
          >
            {clock(guide)}{pointedRate !== null && ` ${formatPercent(pointedRate)}`}
          </span>
        )}
      </div>
      {strands.length > 0 && (
        <div className="watch-overlay-foot" style={{ paddingRight: Math.max(0, plot.width - plot.right) }}>
          <span>{clock(0)}</span>
          {!reducesMotion() && <button type="button" disabled={replay.playing} onClick={replay.start}><PlayIcon size={9} />처음부터</button>}
          <span>{clock(replay.share)}</span>
        </div>
      )}
    </div>
  );
}
