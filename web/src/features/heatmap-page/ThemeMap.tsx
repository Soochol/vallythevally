import { useQueryClient } from "@tanstack/react-query";
import { type FocusEvent, memo, type PointerEvent, useCallback, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { formatPercent, formatPrice } from "../../lib/format";
import { needsStrongInk, rateFill, rateSide } from "../../lib/heat/colors";
import { nameLines, tileLabel, type TileLabel } from "../../lib/heat/tileLabel";
import { quoteBook } from "../../stores/realtime";
import { useSendSymbol } from "../pages/sendSymbol";
import { tradedText, type Arrangement, type SnapshotRow } from "./arrange";
import type { HeatmapSettings } from "./settings";
import { TileMenu, type TileMenuState } from "./TileMenu";
import { addSymbolToThemeNow, addToActiveWatchlist, removeSymbolFromThemeNow, type ThemeChoice } from "./themeQuickEdit";
import type { TileRect } from "./treemap";
import { useElementSize } from "./useElementSize";

export const MAP_WIDTH = 160;
export const MAP_HEIGHT = 90;

interface TileProps {
  row: SnapshotRow;
  rect: TileRect;
  mapWidth: number;
  mapHeight: number;
  range: HeatmapSettings["range"];
  label: TileLabel;
  lines: 1 | 2;
  dimmed: boolean;
  onMenu(code: SymbolCode, x: number, y: number): void;
  onSend(row: SnapshotRow): void;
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

const Tile = memo(function Tile({ row, rect, mapWidth, mapHeight, range, label, lines, dimmed, onMenu, onSend }: TileProps) {
  const { rate, expected } = useLiveRate(row.code, row.changeRate);
  const text = rate === null ? "–" : formatPercent(rate);
  return (
    <button
      type="button"
      className="hm-tile"
      data-code={row.code}
      data-side={rate === null ? "none" : rateSide(rate)}
      data-strong={rate !== null && needsStrongInk(rate, range)}
      data-dim={dimmed ? "true" : undefined}
      aria-label={expected ? `${row.name} ${text} 예상체결` : `${row.name} ${text}`}
      aria-haspopup="menu"
      aria-keyshortcuts="Shift+F10"
      style={{
        left: `${(rect.x / mapWidth) * 100}%`,
        top: `${(rect.y / mapHeight) * 100}%`,
        width: `${(rect.w / mapWidth) * 100}%`,
        height: `${(rect.h / mapHeight) * 100}%`,
        background: rate === null ? "var(--raised)" : rateFill(rate, range),
        ["--name-lines" as string]: lines,
      }}
      onClick={() => onSend(row)}
      onContextMenu={(event) => {
        event.preventDefault();
        onMenu(row.code, event.clientX, event.clientY);
      }}
      onKeyDown={(event) => {
        if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
        event.preventDefault();
        const box = event.currentTarget.getBoundingClientRect();
        onMenu(row.code, box.x, box.bottom);
      }}
    >
      {label !== "none" && (
        <span className="hm-tile-text">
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

interface CardProps {
  row: SnapshotRow;
  rect: TileRect;
  mapWidth: number;
  mapHeight: number;
  themeName: string;
  themeTraded: number;
}

function TileCard({ row, rect, mapWidth, mapHeight, themeName, themeTraded }: CardProps) {
  const subscribe = useMemo(() => (listener: () => void) => quoteBook.subscribe(row.code, listener), [row.code]);
  const quote = useSyncExternalStore(subscribe, () => quoteBook.get(row.code)).quote;
  const rate = quote?.changeRate ?? row.changeRate;
  const expected = quote?.source === "expected";
  const traded = row.tradedMillionWon === null ? "–" : tradedText(row.tradedMillionWon);
  const share = row.tradedMillionWon === null || themeTraded <= 0 ? null : `${((row.tradedMillionWon / themeTraded) * 100).toFixed(1)}%`;
  const right = rect.x + rect.w / 2 > mapWidth / 2;
  const below = rect.y + rect.h / 2 <= mapHeight / 2;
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
          {quote ? formatPrice(quote.price, false) : "–"}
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
    </div>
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
}: ThemeMapProps) {
  const client = useQueryClient();
  const send = useSendSymbol();
  const map = useRef<HTMLDivElement>(null);
  const size = useElementSize(map);
  const [menu, setMenu] = useState<TileMenuState | null>(null);
  const [card, setCard] = useState<SymbolCode | null>(null);

  const openMenu = useCallback((code: SymbolCode, x: number, y: number) => {
    map.current?.querySelector<HTMLButtonElement>(`.hm-tile[data-code="${code}"]`)?.focus();
    setCard(null);
    setMenu({ code, kind: "actions", x, y });
  }, []);

  const sendRow = useCallback((row: SnapshotRow) => send({ code: row.code, name: row.name }), [send]);

  const showCard = (event: { target: EventTarget }) => {
    const code = (event.target as HTMLElement).closest<HTMLElement>(".hm-tile")?.dataset.code;
    setCard((code as SymbolCode | undefined) ?? null);
  };

  const hideCard = (event: PointerEvent<HTMLDivElement> | FocusEvent<HTMLDivElement>) => {
    if (event.relatedTarget instanceof Node && map.current?.contains(event.relatedTarget)) return;
    setCard(null);
  };

  const cardRow = card === null ? undefined : arrangement.rows.find((row) => row.code === card);
  const cardRect = card === null ? undefined : arrangement.rects.get(card);

  return (
    <div className="hm-map-frame">
      <div
        ref={map}
        className="hm-map"
        role="group"
        aria-label={`${theme.name} 칸`}
        onPointerOver={showCard}
        onPointerOut={hideCard}
        onFocus={showCard}
        onBlur={hideCard}
        onKeyDown={(event) => event.key === "Escape" && setCard(null)}
      >
        {arrangement.rows.map((row) => {
          const rect = arrangement.rects.get(row.code);
          if (!rect) return null;
          const px = { w: (rect.w / mapWidth) * size.w, h: (rect.h / mapHeight) * size.h };
          return (
            <Tile
              key={row.code}
              row={row}
              rect={rect}
              mapWidth={mapWidth}
              mapHeight={mapHeight}
              range={range}
              label={tileLabel(px.w, px.h)}
              lines={nameLines(px.h)}
              dimmed={dimmed.has(row.code)}
              onMenu={openMenu}
              onSend={sendRow}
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
          themeName={theme.name}
          themeTraded={themeTraded}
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
          onAddToWatchlist={() => addToActiveWatchlist(menu.code, names.get(menu.code) ?? menu.code)}
          onShowThemes={() => setMenu({ ...menu, kind: "themes" })}
          onBack={() => setMenu({ ...menu, kind: "actions" })}
          onAdd={(target) => void addSymbolToThemeNow(client, target, menu.code, names.get(menu.code) ?? menu.code)}
          onRemove={() => void removeSymbolFromThemeNow(client, theme, menu.code, names.get(menu.code) ?? menu.code)}
          onClose={() => setMenu((open) => (open === menu ? null : open))}
        />
      )}
    </div>
  );
});
