import { Fragment, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import type { GlobalIndexQuote } from "../../api/generated/GlobalIndexQuote";
import { useGlobalIndices } from "../../api/globalIndices";
import { quoteBook } from "../../stores/realtime";
import { useWatchQuotes } from "../../stores/watchQuote";
import {
  buildDomesticTickerItems,
  buildUsTickerItems,
  canRotateTicker,
  DOMESTIC_INDEX_SYMBOLS,
  fitTickerItems,
  TICKER_ROTATE_MS,
  TICKER_SLIDE_MS,
  type TickerGroup,
  type TickerItem,
  type TickerItemId,
} from "./indexTicker";
import "./indexTicker.css";

const EMPTY_GLOBAL_ITEMS: readonly GlobalIndexQuote[] = [];

interface MeasuredLayout {
  readonly availableWidth: number;
  readonly separatorWidth: number;
  readonly itemWidths: ReadonlyMap<TickerItemId, number>;
}

const EMPTY_LAYOUT: MeasuredLayout = {
  availableWidth: 0,
  separatorWidth: 0,
  itemWidths: new Map(),
};

interface SlideTransition {
  readonly exiting: TickerGroup;
  readonly key: number;
}

interface TickerRotationState {
  readonly group: TickerGroup;
  readonly transition: SlideTransition | null;
  readonly seq: number;
}

type TickerRotationAction =
  | { readonly type: "advance"; readonly animate: boolean }
  | { readonly type: "settle" }
  | { readonly type: "reset" };

const INITIAL_ROTATION: TickerRotationState = { group: "domestic", transition: null, seq: 0 };

function rotationReducer(state: TickerRotationState, action: TickerRotationAction): TickerRotationState {
  switch (action.type) {
    case "advance": {
      const next: TickerGroup = state.group === "domestic" ? "us" : "domestic";
      if (!action.animate) return { group: next, transition: null, seq: state.seq };
      const seq = state.seq + 1;
      return { group: next, transition: { exiting: state.group, key: seq }, seq };
    }
    case "settle":
      return state.transition === null ? state : { ...state, transition: null };
    case "reset":
      return state.group === "domestic" && state.transition === null ? state : { ...state, group: "domestic", transition: null };
  }
}

function sameLayout(a: MeasuredLayout, b: MeasuredLayout): boolean {
  if (a.availableWidth !== b.availableWidth || a.separatorWidth !== b.separatorWidth) return false;
  if (a.itemWidths.size !== b.itemWidths.size) return false;
  for (const [id, width] of a.itemWidths) {
    if (b.itemWidths.get(id) !== width) return false;
  }
  return true;
}

function measureElementWidth(el: HTMLElement): number {
  const rectWidth = Math.ceil(el.getBoundingClientRect().width);
  return rectWidth > 0 ? rectWidth : el.offsetWidth;
}

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function TickerItemView({
  item,
  visible,
  measureId,
}: {
  readonly item: TickerItem;
  readonly visible: boolean;
  readonly measureId?: TickerItemId;
}) {
  return (
    <span
      className="status-ticker-item"
      data-ticker-item={visible ? item.id : undefined}
      data-measure-id={measureId}
    >
      <span className="status-ticker-name">{item.label}</span>
      <span className="status-ticker-price num">{item.priceText}</span>
      {item.rateText !== null && (
        <span className="status-ticker-rate num" data-tone={item.tone}>
          {item.rateText}
        </span>
      )}
    </span>
  );
}

function TickerTrack({
  items,
  className,
  visible,
  onAnimationEnd,
}: {
  readonly items: readonly TickerItem[];
  readonly className: string;
  readonly visible: boolean;
  readonly onAnimationEnd?: () => void;
}) {
  return (
    <div className={className} aria-hidden={visible ? undefined : true} onAnimationEnd={onAnimationEnd}>
      {items.map((item, index) => (
        <Fragment key={item.id}>
          {index > 0 && <span aria-hidden="true" className="status-ticker-sep" />}
          <TickerItemView item={item} visible={visible} />
        </Fragment>
      ))}
    </div>
  );
}

export function IndexTicker() {
  useEffect(() => quoteBook.lease(DOMESTIC_INDEX_SYMBOLS), []);
  const quotes = useWatchQuotes(DOMESTIC_INDEX_SYMBOLS);
  const globalQuery = useGlobalIndices();
  const globalItems = globalQuery.data?.items ?? EMPTY_GLOBAL_ITEMS;

  const domesticItems = useMemo(() => buildDomesticTickerItems(quotes, globalItems), [quotes, globalItems]);
  const usItems = useMemo(() => buildUsTickerItems(globalItems), [globalItems]);
  const measureItems = useMemo(() => [...domesticItems, ...usItems], [domesticItems, usItems]);
  const rotatable = canRotateTicker(usItems);

  const [rotation, dispatchRotation] = useReducer(rotationReducer, INITIAL_ROTATION);
  const [hovered, setHovered] = useState(false);
  const [layout, setLayout] = useState<MeasuredLayout>(EMPTY_LAYOUT);

  const containerRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const sepRef = useRef<HTMLSpanElement>(null);
  const readLayoutRef = useRef<() => void>(() => {});

  const activeGroup: TickerGroup = rotatable ? rotation.group : "domestic";
  const transition = rotatable ? rotation.transition : null;

  useEffect(() => {
    if (!rotatable) dispatchRotation({ type: "reset" });
  }, [rotatable]);

  useEffect(() => {
    if (!rotatable || hovered) return;
    const interval = window.setInterval(() => {
      dispatchRotation({ type: "advance", animate: !prefersReducedMotion() });
    }, TICKER_ROTATE_MS);
    return () => window.clearInterval(interval);
  }, [rotatable, hovered]);

  useEffect(() => {
    if (transition === null) return;
    const timer = window.setTimeout(() => dispatchRotation({ type: "settle" }), TICKER_SLIDE_MS);
    return () => window.clearTimeout(timer);
  }, [transition]);

  useLayoutEffect(() => {
    const idByKey = new Map<string, TickerItemId>(measureItems.map((item) => [item.id, item.id]));
    const read = () => {
      const container = containerRef.current;
      const measure = measureRef.current;
      if (container === null || measure === null) return;
      const itemWidths = new Map<TickerItemId, number>();
      for (const node of measure.querySelectorAll<HTMLElement>("[data-measure-id]")) {
        const raw = node.dataset.measureId;
        const id = raw === undefined ? undefined : idByKey.get(raw);
        if (id !== undefined) itemWidths.set(id, measureElementWidth(node));
      }
      const next: MeasuredLayout = {
        availableWidth: container.clientWidth,
        separatorWidth: sepRef.current !== null ? measureElementWidth(sepRef.current) : 0,
        itemWidths,
      };
      setLayout((prev) => (sameLayout(prev, next) ? prev : next));
    };
    readLayoutRef.current = read;
    read();
  }, [measureItems]);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (container === null) return;
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(() => readLayoutRef.current());
      observer.observe(container);
    }
    let active = true;
    document.fonts?.ready.then(() => {
      if (active) readLayoutRef.current();
    });
    return () => {
      active = false;
      observer?.disconnect();
    };
  }, []);

  const itemsForGroup = (target: TickerGroup): readonly TickerItem[] => {
    const source = target === "domestic" ? domesticItems : usItems;
    return fitTickerItems(source, layout.itemWidths, layout.separatorWidth, layout.availableWidth);
  };

  const activeItems = itemsForGroup(activeGroup);
  const exitingItems = transition !== null ? itemsForGroup(transition.exiting) : null;

  return (
    <div ref={containerRef} className="status-ticker">
      <div ref={measureRef} className="status-ticker-measure" aria-hidden="true">
        <span ref={sepRef} className="status-ticker-sep" />
        {measureItems.map((item) => (
          <TickerItemView key={item.id} item={item} visible={false} measureId={item.id} />
        ))}
      </div>
      <div
        className="status-ticker-viewport"
        data-testid="status-index-ticker"
        data-group={activeGroup}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
      >
        {transition !== null && exitingItems !== null ? (
          <>
            <TickerTrack
              key={`exit-${transition.key}`}
              items={exitingItems}
              className="status-ticker-track status-ticker-exit"
              visible={false}
            />
            <TickerTrack
              key={`enter-${transition.key}`}
              items={activeItems}
              className="status-ticker-track status-ticker-enter"
              visible
              onAnimationEnd={() => dispatchRotation({ type: "settle" })}
            />
          </>
        ) : (
          <TickerTrack items={activeItems} className="status-ticker-track" visible />
        )}
      </div>
    </div>
  );
}
