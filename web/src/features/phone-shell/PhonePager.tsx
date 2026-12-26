import { Activity, type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useMediaQuery } from "../../lib/media";
import { settleSwipe, SWIPE_EASING, SWIPE_LOCK_PX, SWIPE_MS, swipeOffset } from "./swipe";

export interface PhonePagerProps<T extends string> {
  readonly ids: readonly T[];
  readonly currentId: T;
  readonly active: boolean;
  readonly onSwipe: (id: T) => void;
  readonly onDrag: (fraction: number | null) => void;
  readonly renderPage: (id: T, current: boolean) => ReactNode;
}

interface Gesture {
  readonly startX: number;
  readonly startY: number;
  locked: boolean;
  x: number;
  time: number;
  velocity: number;
}

const OPT_OUT = 'input[type="range"], [data-phone-swipe="off"], [role="dialog"], .phone-menu-scrim';

function claimsHorizontalTouch(target: EventTarget | null, root: HTMLElement): boolean {
  for (let node = target instanceof Element ? target : null; node && node !== root; node = node.parentElement) {
    if (node.matches(OPT_OUT)) return true;
    const style = getComputedStyle(node);
    if (style.touchAction === "none") return true;
    if ((style.overflowX === "auto" || style.overflowX === "scroll") && node.scrollWidth > node.clientWidth + 1) return true;
  }
  return false;
}

export function PhonePager<T extends string>({ ids, currentId, active, onSwipe, onDrag, renderPage }: PhonePagerProps<T>) {
  const still = useMediaQuery("(prefers-reduced-motion: reduce)");
  const rootRef = useRef<HTMLDivElement | null>(null);
  const pagesRef = useRef(new Map<T, HTMLDivElement>());
  const offsetRef = useRef(0);
  const [shown, setShown] = useState<{ readonly current: T; readonly leaving: T | null }>({ current: currentId, leaving: null });
  const [neighbor, setNeighbor] = useState<T | null>(null);
  const [visited, setVisited] = useState<ReadonlySet<T>>(() => new Set([currentId]));

  if (shown.current !== currentId) {
    setShown({ current: currentId, leaving: active && !still ? shown.current : null });
    setNeighbor(null);
  }
  if (!visited.has(currentId)) setVisited(new Set([...visited, currentId]));

  const width = useCallback(() => rootRef.current?.clientWidth ?? 0, []);
  const sideOf = useCallback((id: T, from: T) => Math.sign(ids.indexOf(id) - ids.indexOf(from)), [ids]);

  const move = useCallback((id: T, x: number) => {
    const page = pagesRef.current.get(id);
    if (page) page.style.transform = x === 0 ? "" : `translateX(${x}px)`;
  }, []);

  const glide = useCallback(
    (id: T, from: number, to: number): Animation | null => {
      const page = pagesRef.current.get(id);
      if (!page || still || typeof page.animate !== "function") return null;
      move(id, to);
      return page.animate([{ transform: `translateX(${from}px)` }, { transform: `translateX(${to}px)` }], {
        duration: SWIPE_MS,
        easing: SWIPE_EASING,
      });
    },
    [move, still],
  );

  useLayoutEffect(() => {
    const { current, leaving } = shown;
    const start = offsetRef.current;
    offsetRef.current = 0;
    move(current, 0);
    if (leaving === null) return;
    const span = sideOf(current, leaving) * width();
    const incoming = glide(current, start + span, 0);
    const outgoing = glide(leaving, start, -span);
    const done = () => setShown((value) => (value.leaving === leaving ? { current: value.current, leaving: null } : value));
    if (!incoming || !outgoing) {
      done();
      return;
    }
    let cancelled = false;
    Promise.all([incoming.finished, outgoing.finished]).then(
      () => {
        if (!cancelled) done();
      },
      () => {},
    );
    return () => {
      cancelled = true;
      incoming.cancel();
      outgoing.cancel();
      move(leaving, 0);
    };
  }, [shown.current, shown.leaving, glide, move, sideOf, width]);

  useLayoutEffect(() => {
    if (neighbor !== null) move(neighbor, offsetRef.current + sideOf(neighbor, currentId) * width());
  }, [neighbor, currentId, move, sideOf, width]);

  const latest = useRef({ currentId, neighbor, onSwipe, onDrag });
  useLayoutEffect(() => {
    latest.current = { currentId, neighbor, onSwipe, onDrag };
  });

  useEffect(() => {
    const root = rootRef.current;
    if (!root || !active) return;
    let gesture: Gesture | null = null;
    let target: T | null = null;

    const snapBack = () => {
      const { currentId: current } = latest.current;
      const from = offsetRef.current;
      offsetRef.current = 0;
      latest.current.onDrag(null);
      const settling = glide(current, from, 0);
      move(current, 0);
      if (target === null) return;
      const side = sideOf(target, current) * width();
      const other = glide(target, from + side, side);
      const drop = () => setNeighbor(null);
      if (settling && other) other.onfinish = drop;
      else drop();
      target = null;
    };

    const release = () => {
      const lost = gesture;
      gesture = null;
      if (lost?.locked) snapBack();
    };

    const onStart = (event: TouchEvent) => {
      release();
      const touch = event.touches[0];
      if (!touch || event.touches.length !== 1 || claimsHorizontalTouch(event.target, root)) return;
      gesture = { startX: touch.clientX, startY: touch.clientY, locked: false, x: touch.clientX, time: event.timeStamp, velocity: 0 };
    };

    const onMove = (event: TouchEvent) => {
      const touch = event.touches[0];
      if (!gesture || !touch) return;
      if (event.touches.length !== 1) {
        release();
        return;
      }
      const dx = touch.clientX - gesture.startX;
      if (!gesture.locked) {
        const dy = touch.clientY - gesture.startY;
        if (Math.max(Math.abs(dx), Math.abs(dy)) < SWIPE_LOCK_PX) return;
        if (Math.abs(dy) >= Math.abs(dx)) {
          gesture = null;
          return;
        }
        gesture.locked = true;
      }
      if (event.cancelable) event.preventDefault();
      const elapsed = event.timeStamp - gesture.time;
      if (elapsed > 0) gesture.velocity = (touch.clientX - gesture.x) / elapsed;
      gesture.x = touch.clientX;
      gesture.time = event.timeStamp;

      const { currentId: current, neighbor: attached } = latest.current;
      const next = ids[ids.indexOf(current) + (dx < 0 ? 1 : -1)] ?? null;
      target = next;
      if (attached !== next) {
        setNeighbor(next);
        if (next !== null) setVisited((value) => (value.has(next) ? value : new Set([...value, next])));
      }
      const offset = swipeOffset(dx, next !== null);
      offsetRef.current = offset;
      move(current, offset);
      if (next !== null) move(next, offset + sideOf(next, current) * width());
      latest.current.onDrag(width() === 0 ? 0 : -offset / width());
    };

    const onEnd = (event: TouchEvent) => {
      const ended = gesture;
      gesture = null;
      if (!ended?.locked) return;
      const stale = event.timeStamp - ended.time > 100;
      const dx = ended.x - ended.startX;
      if (target !== null && settleSwipe(dx, stale ? 0 : ended.velocity)) {
        const next = target;
        target = null;
        latest.current.onDrag(null);
        latest.current.onSwipe(next);
        return;
      }
      snapBack();
    };

    root.addEventListener("touchstart", onStart, { passive: true });
    root.addEventListener("touchmove", onMove, { passive: false });
    root.addEventListener("touchend", onEnd, { passive: true });
    root.addEventListener("touchcancel", release, { passive: true });
    return () => {
      release();
      root.removeEventListener("touchstart", onStart);
      root.removeEventListener("touchmove", onMove);
      root.removeEventListener("touchend", onEnd);
      root.removeEventListener("touchcancel", release);
    };
  }, [active, ids, glide, move, sideOf, width]);

  return (
    <div ref={rootRef} className="phone-pager" data-testid="phone-pager">
      {ids
        .filter((id) => visited.has(id) || id === currentId)
        .map((id) => {
          const current = id === currentId;
          const visible = current || id === neighbor || id === shown.leaving;
          return (
            <Activity key={id} mode={visible ? "visible" : "hidden"}>
              <div
                ref={(node) => {
                  if (node) pagesRef.current.set(id, node);
                  return () => {
                    pagesRef.current.delete(id);
                  };
                }}
                className="phone-pager-page"
                data-phone-view={id}
                inert={!current}
              >
                {renderPage(id, current)}
              </div>
            </Activity>
          );
        })}
    </div>
  );
}
