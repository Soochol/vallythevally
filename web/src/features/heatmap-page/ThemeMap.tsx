import { useQueryClient } from "@tanstack/react-query";
import { type FocusEvent, type KeyboardEvent, memo, type PointerEvent, useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { formatKrwCompact, formatPercent, formatPrice } from "../../lib/format";
import { needsStrongInk, rateFill, rateSide } from "../../lib/heat/colors";
import { nameLines, tileLabel, type TileLabel } from "../../lib/heat/tileLabel";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { quoteBook } from "../../stores/realtime";
import { DialogFrame } from "../../ui/DialogParts";
import { CloseIcon } from "../../ui/icons";
import { useSendSymbol } from "../pages/sendSymbol";
import type { Arrangement, SnapshotRow } from "./arrange";
import { type NavDirection, nearestInDirection } from "./mapNav";
import type { HeatmapSettings } from "./settings";
import { TileMenu, type TileMenuState } from "./TileMenu";
import { addSymbolToThemeNow, removeSymbolFromThemeNow, type ThemeChoice } from "./themeQuickEdit";
import { putWatchSymbolAtPutTarget } from "../watch/watchlistEdits";
import type { TileRect } from "./treemap";
import { type Size, useElementSize } from "./useElementSize";
import type { InlineEditActions } from "./useHeatmapInlineEdit";

export const MAP_WIDTH = 160;
export const MAP_HEIGHT = 90;

const LONG_PRESS_MS = 500;
const LONG_PRESS_MOVE_PX = 8;

const ARROW_TO_DIRECTION: Record<string, NavDirection> = {
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
};

type TileTextSize = "base" | "big" | "huge";

function tileTextSize(widthPx: number, heightPx: number): TileTextSize {
  if (widthPx >= 200 && heightPx >= 110) return "huge";
  if (widthPx >= 120 && heightPx >= 70) return "big";
  return "base";
}

const RATE_ONLY_MIN_WIDTH = 52;

function fittingLabel(widthPx: number, heightPx: number): TileLabel {
  const label = tileLabel(widthPx, heightPx);
  return label === "rate" && widthPx < RATE_ONLY_MIN_WIDTH ? "none" : label;
}

interface TileProps {
  themeId: string;
  row: SnapshotRow;
  rect: TileRect;
  mapWidth: number;
  mapHeight: number;
  range: HeatmapSettings["range"];
  label: TileLabel;
  lines: 1 | 2;
  textSize: TileTextSize;
  dimmed: boolean;
  tabIndex: 0 | -1;
  onActivate(code: SymbolCode): void;
  onNavigate(code: SymbolCode, direction: NavDirection): void;
  onMenu(code: SymbolCode, x: number, y: number): void;
  onSend(row: SnapshotRow): void;
  onTouchStart(code: SymbolCode, x: number, y: number): void;
  onTouchMove(x: number, y: number): void;
  onTouchEnd(): void;
  consumeLongPress(): boolean;
}

interface LiveRate {
  readonly rate: number | null;
  readonly expected: boolean;
}

function useLiveRate(code: SymbolCode, fallback: number | null): LiveRate {
  const subscribe = useMemo(() => (listener: () => void) => quoteBook.subscribe(code, listener), [code]);
  const live = useSyncExternalStore(subscribe, () => quoteBook.get(code));
  return {
    rate: live.quote?.changeRate ?? fallback,
    expected: live.quote?.source === "expected",
  };
}

const Tile = memo(function Tile({
  themeId,
  row,
  rect,
  mapWidth,
  mapHeight,
  range,
  label,
  lines,
  textSize,
  dimmed,
  tabIndex,
  onActivate,
  onNavigate,
  onMenu,
  onSend,
  onTouchStart,
  onTouchMove,
  onTouchEnd,
  consumeLongPress,
}: TileProps) {
  const { rate, expected } = useLiveRate(row.code, row.changeRate);
  const text = rate === null ? "–" : formatPercent(rate);
  return (
    <button
      type="button"
      className="hm-tile"
      tabIndex={tabIndex}
      data-code={row.code}
      data-theme={themeId}
      data-side={rate === null ? "none" : rateSide(rate)}
      data-strong={rate !== null && needsStrongInk(rate, range)}
      data-dim={dimmed ? "true" : undefined}
      data-text-size={textSize}
      aria-label={expected ? `${row.name} ${text} 예상체결` : `${row.name} ${text}`}
      aria-haspopup="menu"
      aria-keyshortcuts="Shift+F10"
      style={{
        left: `${(rect.x / mapWidth) * 100}%`,
        top: `${(rect.y / mapHeight) * 100}%`,
        width: `${(rect.w / mapWidth) * 100}%`,
        height: `${(rect.h / mapHeight) * 100}%`,
        backgroundColor: rate === null ? "var(--raised)" : rateFill(rate, range),
        ["--name-lines" as string]: lines,
      }}
      onFocus={() => onActivate(row.code)}
      onClick={() => {
        if (consumeLongPress()) return;
        onActivate(row.code);
        onSend(row);
      }}
      onPointerDown={(event) => {
        if (event.pointerType !== "touch") return;
        onTouchStart(row.code, event.clientX, event.clientY);
      }}
      onPointerMove={(event) => {
        if (event.pointerType !== "touch") return;
        onTouchMove(event.clientX, event.clientY);
      }}
      onPointerUp={(event) => {
        if (event.pointerType !== "touch") return;
        onTouchEnd();
      }}
      onPointerCancel={(event) => {
        if (event.pointerType !== "touch") return;
        onTouchEnd();
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        onActivate(row.code);
        onMenu(row.code, event.clientX, event.clientY);
      }}
      onKeyDown={(event: KeyboardEvent<HTMLButtonElement>) => {
        const direction = ARROW_TO_DIRECTION[event.key];
        if (direction) {
          event.preventDefault();
          onNavigate(row.code, direction);
          return;
        }
        if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
        event.preventDefault();
        const box = event.currentTarget.getBoundingClientRect();
        onMenu(row.code, box.x, box.bottom);
      }}
    >
      {label !== "none" && (
        <span className="hm-tile-text" data-rate-only={label === "rate" ? "" : undefined}>
          {label === "full" && <b className="hm-tile-name">{row.name}</b>}
          {expected ? (
            <span className="hm-tile-rate" data-expected="true">
              <span className="hm-tile-rate-value">{text}</span>
              <span className="hm-tile-star" aria-hidden="true">*</span>
            </span>
          ) : (
            <span className="hm-tile-rate">{text}</span>
          )}
        </span>
      )}
    </button>
  );
});

interface CardOrigin {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface CardProps {
  row: SnapshotRow;
  rect: TileRect;
  mapWidth: number;
  mapHeight: number;
  cardOrigin?: CardOrigin;
  themeName: string;
  themeTraded: number;
}

function TileCard({ row, rect, mapWidth, mapHeight, cardOrigin, themeName, themeTraded }: CardProps) {
  const subscribe = useMemo(() => (listener: () => void) => quoteBook.subscribe(row.code, listener), [row.code]);
  const quote = useSyncExternalStore(subscribe, () => quoteBook.get(row.code)).quote;
  const price = quote?.price ?? row.price;
  const rate = quote?.changeRate ?? row.changeRate;
  const expected = quote?.source === "expected";
  const traded = row.tradedMillionWon === null ? "–" : formatKrwCompact(row.tradedMillionWon, "full");
  const share = row.tradedMillionWon === null || themeTraded <= 0 ? null : `${((row.tradedMillionWon / themeTraded) * 100).toFixed(1)}%`;
  const originX = cardOrigin?.x ?? 0;
  const originY = cardOrigin?.y ?? 0;
  const boundsW = cardOrigin?.w ?? mapWidth;
  const boundsH = cardOrigin?.h ?? mapHeight;
  const right = originX + rect.x + rect.w / 2 > boundsW / 2;
  const below = originY + rect.y + rect.h / 2 <= boundsH / 2;
  const topPct = below ? Math.min(rect.y + rect.h, mapHeight) : Math.max(rect.y, 0);
  return (
    <div
      role="tooltip"
      className="hm-tile-card"
      data-flip-x={right}
      data-flip-y={!below}
      style={{ left: `${((right ? rect.x : rect.x + rect.w) / mapWidth) * 100}%`, top: `${(topPct / mapHeight) * 100}%` }}
    >
      <strong>{row.name}</strong>
      <span>{row.code}</span>
      <dl>
        <dt>현재가</dt>
        <dd>
          {price === null ? "–" : formatPrice(price, false)}
          {expected && <span aria-hidden="true">*</span>}
        </dd>
        <dt>등락률</dt>
        <dd data-side={rate === null ? "none" : rateSide(rate)}>{rate === null ? "–" : formatPercent(rate)}</dd>
        <dt>거래대금</dt>
        <dd>{traded}</dd>
        {share && (
          <>
            <dt>{themeName} 안 비중</dt>
            <dd>{share}</dd>
          </>
        )}
      </dl>
      <p className="hm-tile-card-hint">누르기 차트로 · 우클릭 메뉴</p>
    </div>
  );
}

interface TileSheetProps {
  row: SnapshotRow;
  themeName: string;
  themeTraded: number;
  onSend(): void;
  onAddToWatchlist(): void;
  onRemove(): void;
  onClose(): void;
}

function TileSheet({ row, themeName, themeTraded, onSend, onAddToWatchlist, onRemove, onClose }: TileSheetProps) {
  const titleId = useId();
  const subscribe = useMemo(() => (listener: () => void) => quoteBook.subscribe(row.code, listener), [row.code]);
  const quote = useSyncExternalStore(subscribe, () => quoteBook.get(row.code)).quote;
  const price = quote?.price ?? row.price;
  const rate = quote?.changeRate ?? row.changeRate;
  const expected = quote?.source === "expected";
  const side = rate === null ? "none" : rateSide(rate);
  const traded = row.tradedMillionWon === null ? "–" : formatKrwCompact(row.tradedMillionWon, "full");
  const share = row.tradedMillionWon === null || themeTraded <= 0 ? null : `${((row.tradedMillionWon / themeTraded) * 100).toFixed(1)}%`;

  return (
    <DialogFrame labelledBy={titleId} width="w-[420px] max-w-full" onClose={onClose}>
      <div className="ui-dialog-head">
        <div className="hm-sheet-title-wrap">
          <h2 id={titleId}>{row.name}</h2>
          <span className="hm-sheet-sub">{row.code} · {themeName}</span>
        </div>
        <button type="button" className="icon-btn hm-sheet-close" aria-label="닫기" onClick={onClose}>
          <CloseIcon size={16} />
        </button>
      </div>
      <div className="hm-sheet-body">
        <dl className="hm-sheet-metrics">
          <div>
            <dt>현재가</dt>
            <dd>
              {price === null ? "–" : formatPrice(price, false)}
              {expected && <span aria-hidden="true">*</span>}
            </dd>
          </div>
          <div>
            <dt>등락률</dt>
            <dd data-side={side}>{rate === null ? "–" : formatPercent(rate)}</dd>
          </div>
          <div>
            <dt>거래대금</dt>
            <dd>{traded}</dd>
          </div>
          {share && (
            <div>
              <dt>{themeName} 안 비중</dt>
              <dd>{share}</dd>
            </div>
          )}
        </dl>
        <div className="hm-sheet-actions">
          <button
            type="button"
            className="btn-primary hm-sheet-action"
            onClick={() => {
              onSend();
              onClose();
            }}
          >
            차트에서 열기
          </button>
          <button
            type="button"
            className="btn hm-sheet-action"
            onClick={() => {
              onAddToWatchlist();
              onClose();
            }}
          >
            관심
          </button>
          <button
            type="button"
            className="btn hm-sheet-action hm-sheet-danger"
            onClick={() => {
              onRemove();
              onClose();
            }}
          >
            테마에서 빼기
          </button>
        </div>
      </div>
    </DialogFrame>
  );
}

export interface ThemeMapProps {
  theme: ThemeChoice;
  arrangement: Arrangement;
  range: HeatmapSettings["range"];
  themeTraded: number;
  dimmed: ReadonlySet<SymbolCode>;
  themes: readonly ThemeChoice[];
  names: ReadonlyMap<SymbolCode, string>;
  mapWidth?: number;
  mapHeight?: number;
  measuredSize?: Size;
  cardOrigin?: CardOrigin;
  fill?: boolean;
  edit?: InlineEditActions;
}

export const ThemeMap = memo(function ThemeMap({
  theme,
  arrangement,
  range,
  themeTraded,
  dimmed,
  themes,
  names,
  mapWidth = MAP_WIDTH,
  mapHeight = MAP_HEIGHT,
  measuredSize,
  cardOrigin,
  fill = false,
  edit,
}: ThemeMapProps) {
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const client = useQueryClient();
  const send = useSendSymbol();
  const map = useRef<HTMLDivElement>(null);
  const observedSize = useElementSize(map, measuredSize === undefined);
  const size = measuredSize ?? observedSize;
  const [menu, setMenu] = useState<TileMenuState | null>(null);
  const [card, setCard] = useState<SymbolCode | null>(null);
  const [sheetCode, setSheetCode] = useState<SymbolCode | null>(null);
  const [activeCode, setActiveCode] = useState<SymbolCode | null>(null);

  const pressTimer = useRef<number | null>(null);
  const pressOrigin = useRef<{ x: number; y: number } | null>(null);
  const suppressClick = useRef(false);

  const cancelTouchTimer = useCallback(() => {
    if (pressTimer.current !== null) {
      window.clearTimeout(pressTimer.current);
      pressTimer.current = null;
    }
    pressOrigin.current = null;
  }, []);

  useEffect(() => cancelTouchTimer, [cancelTouchTimer]);

  const rectsList = useMemo(() => [...arrangement.rects.values()], [arrangement.rects]);

  const openMenu = useCallback((code: SymbolCode, x: number, y: number) => {
    map.current?.querySelector<HTMLButtonElement>(`.hm-tile[data-code="${code}"]`)?.focus();
    setCard(null);
    setMenu({ code, kind: "actions", x, y });
  }, []);

  const handleTouchStart = useCallback((code: SymbolCode, x: number, y: number) => {
    cancelTouchTimer();
    suppressClick.current = false;
    pressOrigin.current = { x, y };
    pressTimer.current = window.setTimeout(() => {
      pressTimer.current = null;
      pressOrigin.current = null;
      suppressClick.current = true;
      setActiveCode(code);
      openMenu(code, x, y);
    }, LONG_PRESS_MS);
  }, [cancelTouchTimer, openMenu]);

  const handleTouchMove = useCallback((x: number, y: number) => {
    const origin = pressOrigin.current;
    if (!origin) return;
    if (Math.hypot(x - origin.x, y - origin.y) > LONG_PRESS_MOVE_PX) cancelTouchTimer();
  }, [cancelTouchTimer]);

  const consumeLongPress = useCallback(() => {
    if (!suppressClick.current) return false;
    suppressClick.current = false;
    return true;
  }, []);

  const handleNavigate = useCallback((code: SymbolCode, direction: NavDirection) => {
    const target = nearestInDirection(rectsList, code, direction) as SymbolCode | null;
    if (!target) return;
    setActiveCode(target);
    map.current?.querySelector<HTMLButtonElement>(`.hm-tile[data-code="${target}"]`)?.focus();
  }, [rectsList]);

  const sendRow = useCallback((row: SnapshotRow) => {
    if (!desktop) {
      setCard(null);
      setSheetCode(row.code);
      return;
    }
    send({ code: row.code, name: row.name });
  }, [desktop, send]);

  const showCard = (event: { target: EventTarget }) => {
    if (!desktop) return;
    const code = (event.target as HTMLElement).closest<HTMLElement>(".hm-tile")?.dataset.code;
    setCard((code as SymbolCode | undefined) ?? null);
  };

  const hideCard = (event: PointerEvent<HTMLDivElement> | FocusEvent<HTMLDivElement>) => {
    if (!desktop) return;
    if (event.relatedTarget instanceof Node && map.current?.contains(event.relatedTarget)) return;
    setCard(null);
  };

  const tabCode = activeCode !== null && arrangement.rects.has(activeCode) ? activeCode : (arrangement.rows[0]?.code ?? null);
  const cardRow = desktop && card !== null ? arrangement.rows.find((row) => row.code === card) : undefined;
  const cardRect = desktop && card !== null ? arrangement.rects.get(card) : undefined;
  const sheetRow = !desktop && sheetCode !== null ? arrangement.rows.find((row) => row.code === sheetCode) : undefined;

  return (
    <div className="hm-map-frame" data-fill={fill ? "" : undefined}>
      <div
        ref={map}
        className="hm-map"
        data-fill={fill ? "" : undefined}
        role="group"
        aria-label={`${theme.name} 칸`}
        onPointerOver={showCard}
        onPointerOut={hideCard}
        onFocus={showCard}
        onBlur={hideCard}
        onKeyDown={(event) => {
          if (event.key === "Escape" && card !== null) setCard(null);
        }}
      >
        {arrangement.rows.map((row) => {
          const rect = arrangement.rects.get(row.code);
          if (!rect) return null;
          const px = { w: (rect.w / mapWidth) * size.w, h: (rect.h / mapHeight) * size.h };
          return (
            <Tile
              key={`${theme.id}:${row.code}`}
              themeId={theme.id}
              row={row}
              rect={rect}
              mapWidth={mapWidth}
              mapHeight={mapHeight}
              range={range}
              label={fittingLabel(px.w, px.h)}
              lines={nameLines(px.h)}
              textSize={tileTextSize(px.w, px.h)}
              dimmed={dimmed.has(row.code)}
              tabIndex={row.code === tabCode ? 0 : -1}
              onActivate={setActiveCode}
              onNavigate={handleNavigate}
              onMenu={openMenu}
              onSend={sendRow}
              onTouchStart={handleTouchStart}
              onTouchMove={handleTouchMove}
              onTouchEnd={cancelTouchTimer}
              consumeLongPress={consumeLongPress}
            />
          );
        })}
      </div>
      {cardRow && cardRect && !menu && (
        <TileCard
          row={cardRow}
          rect={cardRect}
          mapWidth={mapWidth}
          mapHeight={mapHeight}
          cardOrigin={cardOrigin}
          themeName={theme.name}
          themeTraded={themeTraded}
        />
      )}
      {sheetRow && !menu && (
        <TileSheet
          row={sheetRow}
          themeName={theme.name}
          themeTraded={themeTraded}
          onSend={() => send({ code: sheetRow.code, name: sheetRow.name })}
          onAddToWatchlist={() => putWatchSymbolAtPutTarget({ code: sheetRow.code, name: sheetRow.name })}
          onRemove={() => {
            if (edit) edit.removeSymbol(theme.id, sheetRow.code, sheetRow.name);
            else void removeSymbolFromThemeNow(client, theme, sheetRow.code, sheetRow.name);
          }}
          onClose={() => setSheetCode(null)}
        />
      )}
      {menu && (
        <TileMenu
          name={names.get(menu.code) ?? menu.code}
          code={menu.code}
          current={theme}
          themes={themes}
          menu={menu}
          root={map}
          onSend={() => send({ code: menu.code, name: names.get(menu.code) ?? menu.code })}
          onAddToWatchlist={() => putWatchSymbolAtPutTarget({ code: menu.code, name: names.get(menu.code) ?? menu.code })}
          onShowThemes={() => setMenu({ ...menu, kind: "themes" })}
          onBack={() => setMenu({ ...menu, kind: "actions" })}
          onAdd={(target) => {
            const name = names.get(menu.code) ?? menu.code;
            if (edit) edit.addSymbol(target.id, menu.code, name);
            else void addSymbolToThemeNow(client, target, menu.code, name);
          }}
          onRemove={() => {
            const name = names.get(menu.code) ?? menu.code;
            if (edit) edit.removeSymbol(theme.id, menu.code, name);
            else void removeSymbolFromThemeNow(client, theme, menu.code, name);
          }}
          onClose={() => setMenu((open) => (open === menu ? null : open))}
        />
      )}
    </div>
  );
});
