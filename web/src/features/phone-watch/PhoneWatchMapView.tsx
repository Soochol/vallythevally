import { type RefObject, useCallback, useMemo, useRef, useSyncExternalStore } from "react";
import type { Quote } from "../../api/generated/Quote";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { useSymbolInfos } from "../../api/queries";
import { tradedQuoteOf } from "../../stores/quoteBook";
import { quoteBook } from "../../stores/realtime";
import type { PhoneStockContext } from "../phone-shell";
import { MiniHeatmap, type MiniMapTile, PHONE_MAX_QUOTE_SUBSCRIPTIONS } from "../phone-ui";
import { useBookOpeningQuotes } from "../watch/useOpeningQuote";
import { buildWatchMapTiles } from "./model";

export interface PhoneWatchMapViewProps {
  readonly codes: readonly SymbolCode[];
  readonly totalUniqueCount: number;
  readonly allSymbols: readonly SymbolCode[];
  readonly scrollRef: RefObject<HTMLDivElement | null>;
  readonly onOpenStock: (
    symbol: string,
    options?: { readonly section?: string; readonly context?: PhoneStockContext },
  ) => void;
}

function sameQuoteList(a: readonly (Quote | undefined)[], b: readonly (Quote | undefined)[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const qa = a[i];
    const qb = b[i];
    if (qa === qb) continue;
    if (!qa || !qb) return false;
    if (qa.changeRate !== qb.changeRate || qa.tradedMillionWon !== qb.tradedMillionWon || qa.source !== qb.source) return false;
  }
  return true;
}

function useQuoteSnapshots(codes: readonly SymbolCode[]): readonly (Quote | undefined)[] {
  const cachedRef = useRef<readonly (Quote | undefined)[]>([]);
  const quoteOf = useBookOpeningQuotes(codes);
  const subscribe = useCallback(
    (listener: () => void) => {
      const unsubs = codes.map((code) => quoteBook.subscribe(code, listener));
      return () => {
        for (const unsub of unsubs) unsub();
      };
    },
    [codes],
  );

  const getSnapshot = useCallback((): readonly (Quote | undefined)[] => {
    const next = codes.map(quoteOf);
    if (sameQuoteList(cachedRef.current, next)) return cachedRef.current;
    cachedRef.current = next;
    return next;
  }, [codes, quoteOf]);

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function PhoneWatchMapView({
  codes,
  totalUniqueCount,
  allSymbols,
  scrollRef,
  onOpenStock,
}: PhoneWatchMapViewProps) {
  const capped = useMemo(() => codes.slice(0, PHONE_MAX_QUOTE_SUBSCRIPTIONS), [codes]);
  const infos = useSymbolInfos(capped);
  const nameMap = useMemo(() => new Map(infos.map((info) => [info.code, info.name] as const)), [infos]);
  const quotes = useQuoteSnapshots(capped);

  const tiles = useMemo(() => {
    const quoteByCode = new Map<SymbolCode, Quote | undefined>();
    for (let i = 0; i < capped.length; i++) quoteByCode.set(capped[i]!, quotes[i]);
    return buildWatchMapTiles(
      capped,
      (code) => nameMap.get(code) ?? code,
      (code) => quoteByCode.get(code),
      PHONE_MAX_QUOTE_SUBSCRIPTIONS,
    );
  }, [capped, nameMap, quotes]);

  const handleSelect = (tile: MiniMapTile) => {
    const quote = tradedQuoteOf(quoteBook.get(tile.id));
    onOpenStock(tile.id, {
      context: {
        listSymbols: allSymbols,
        previewName: tile.label,
        previewPrice: quote?.price,
        previewChangeRate: quote?.changeRate,
      },
    });
  };

  const mapHeight = tiles.length <= 6 ? 220 : tiles.length <= 12 ? 320 : 420;

  return (
    <div ref={scrollRef} className="phone-watch-map-wrap">
      {totalUniqueCount > PHONE_MAX_QUOTE_SUBSCRIPTIONS && (
        <p className="phone-watch-map-note">
          {`상위 ${PHONE_MAX_QUOTE_SUBSCRIPTIONS}종목 표시 · 전체 ${totalUniqueCount}종목`}
        </p>
      )}
      <MiniHeatmap
        tiles={tiles}
        variant="grid"
        height={mapHeight}
        label="관심종목 지도"
        onSelect={handleSelect}
      />
      <p className="phone-watch-map-note">넓이 = 거래대금 · 진하기 = 등락</p>
    </div>
  );
}
