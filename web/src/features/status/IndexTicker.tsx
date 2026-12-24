import { Fragment, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import type { GlobalIndexQuote } from "../../api/generated/GlobalIndexQuote";
import type { UsIndexFuturesQuote } from "../../api/generated/UsIndexFuturesQuote";
import { useGlobalIndices } from "../../api/globalIndices";
import { useUsIndexFutures } from "../../api/usIndexFutures";
import { useIsVisitor } from "../../stores/persist";
import { quoteBook } from "../../stores/realtime";
import { useWatchQuotes } from "../../stores/watchQuote";
import {
  buildDomesticTickerItems,
  buildFuturesTickerItems,
  buildUsTickerItems,
  canRotateTicker,
  DOMESTIC_INDEX_SYMBOLS,
  fitTickerItems,
  FUTURES_GROUP_NOTE,
  nextTickerGroup,
  TICKER_ROTATE_MS,
  TICKER_SLIDE_MS,
  tickerGroupNote,
  tickerGroupsInOrder,
  type TickerGroup,
  type TickerGroupNote,
  type TickerItem,
  type TickerItemId,
} from "./indexTicker";
import "./indexTicker.css";

const EMPTY_GLOBAL_ITEMS: readonly GlobalIndexQuote[] = [];
const EMPTY_FUTURES_ITEMS: readonly UsIndexFuturesQuote[] = [];

interface MeasuredLayout {
  readonly availableWidth: number;
  readonly separatorWidth: number;
  readonly itemWidths: ReadonlyMap<TickerItemId, number>;
  readonly noteWidth: number;
}

const EMPTY_LAYOUT: MeasuredLayout = {
  availableWidth: 0,
  separatorWidth: 0,
  itemWidths: new Map(),
  noteWidth: 0,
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
  | { readonly type: "advance"; readonly animate: boolean; readonly groups: readonly TickerGroup[] }
  | { readonly type: "settle" }
  | { readonly type: "reset" };

const INITIAL_ROTATION: TickerRotationState = { group: "domestic", transition: null, seq: 0 };

function rotationReducer(state: TickerRotationState, action: TickerRotationAction): TickerRotationState {
  switch (action.type) {
    case "advance": {
      const next = nextTickerGroup(state.group, action.groups);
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
  if (a.availableWidth !== b.availableWidth || a.separatorWidth !== b.separatorWidth || a.noteWidth !== b.noteWidth) return false;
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
  note,
  className,
  visible,
  onAnimationEnd,
}: {
  readonly items: readonly TickerItem[];
  readonly note: TickerGroupNote | null;
  readonly className: string;
  readonly visible: boolean;
  readonly onAnimationEnd?: () => void;
}) {
  return (
    <div className={className} aria-hidden={visible ? undefined : true} onAnimationEnd={onAnimationEnd}>
      {note !== null && <span className="status-ticker-note status-ticker-note-lead">{note.lead}</span>}
      {items.map((item, index) => (
        <Fragment key={item.id}>
          {index > 0 && <span aria-hidden="true" className="status-ticker-sep" />}
          <TickerItemView item={item} visible={visible} />
        </Fragment>
      ))}
      {note !== null && <span className="status-ticker-note status-ticker-note-trail">{note.trail}</span>}
    </div>
  );
}

export function IndexTicker() {
  useEffect(() => quoteBook.lease(DOMESTIC_INDEX_SYMBOLS), []);
  const quotes = useWatchQuotes(DOMESTIC_INDEX_SYMBOLS);
  const globalQuery = useGlobalIndices(!useIsVisitor());
  const globalItems = globalQuery.data?.items ?? EMPTY_GLOBAL_ITEMS;
  const futuresQuery = useUsIndexFutures();
  const futuresQuotes = futuresQuery.data?.items ?? EMPTY_FUTURES_ITEMS;

  const domesticItems = useMemo(() => buildDomesticTickerItems(quotes, globalItems), [quotes, globalItems]);
  const usItems = useMemo(() => buildUsTickerItems(globalItems), [globalItems]);
  const futuresItems = useMemo(() => buildFuturesTickerItems(futuresQuotes), [futuresQuotes]);
  const measureItems = useMemo(() => [...domesticItems, ...usItems, ...futuresItems], [domesticItems, usItems, futuresItems]);
  const groups = useMemo(() => tickerGroupsInOrder(usItems, futuresItems), [usItems, futuresItems]);
  const rotatable = canRotateTicker(groups);

  const [rotation, dispatchRotation] = useReducer(rotationReducer, INITIAL_ROTATION);
  const [hovered, setHovered] = useState(false);
  const [layout, setLayout] = useState<MeasuredLayout>(EMPTY_LAYOUT);

  const containerRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const sepRef = useRef<HTMLSpanElement>(null);
  const noteRef = useRef<HTMLSpanElement>(null);
  const readLayoutRef = useRef<() => void>(() => {});

  const activeGroup: TickerGroup = rotatable && groups.includes(rotation.group) ? rotation.group : "domestic";
  const transition = rotatable ? rotation.transition : null;

  useEffect(() => {
    if (!rotatable) dispatchRotation({ type: "reset" });
  }, [rotatable]);

  useEffect(() => {
    if (!rotatable || hovered) return;
    const interval = window.setInterval(() => {
      dispatchRotation({ type: "advance", animate: !prefersReducedMotion(), groups });
    }, TICKER_ROTATE_MS);
    return () => window.clearInterval(interval);
  }, [rotatable, hovered, groups]);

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
        noteWidth: noteRef.current !== null ? measureElementWidth(noteRef.current) : 0,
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
    const source = target === "domestic" ? domesticItems : target === "us" ? usItems : futuresItems;
    const reserved = tickerGroupNote(target) === null ? 0 : layout.noteWidth;
    const available = layout.availableWidth > 0 ? Math.max(1, layout.availableWidth - reserved) : layout.availableWidth;
    return fitTickerItems(source, layout.itemWidths, layout.separatorWidth, available);
  };

  const activeItems = itemsForGroup(activeGroup);
  const exitingItems = transition !== null ? itemsForGroup(transition.exiting) : null;

  return (
    <div ref={containerRef} className="status-ticker">
      <div ref={measureRef} className="status-ticker-measure" aria-hidden="true">
        <span ref={sepRef} className="status-ticker-sep" />
        <span ref={noteRef} className="status-ticker-measure-notes">
          <span className="status-ticker-note status-ticker-note-lead">{FUTURES_GROUP_NOTE.lead}</span>
          <span className="status-ticker-note status-ticker-note-trail">{FUTURES_GROUP_NOTE.trail}</span>
        </span>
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
              note={tickerGroupNote(transition.exiting)}
              className="status-ticker-track status-ticker-exit"
              visible={false}
            />
            <TickerTrack
              key={`enter-${transition.key}`}
              items={activeItems}
              note={tickerGroupNote(activeGroup)}
              className="status-ticker-track status-ticker-enter"
              visible
              onAnimationEnd={() => dispatchRotation({ type: "settle" })}
            />
          </>
        ) : (
          <TickerTrack items={activeItems} note={tickerGroupNote(activeGroup)} className="status-ticker-track" visible />
        )}
      </div>
    </div>
  );
}
