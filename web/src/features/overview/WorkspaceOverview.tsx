import { type RefObject, useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { WindowId, WindowKind } from "../../layout/kinds";
import { WINDOW_KINDS } from "../../layout/kinds";
import type { Rect } from "../../layout/placement";
import { matchHotkey } from "../../lib/hotkeys";
import { isTypingTarget } from "../../lib/typingTarget";
import { useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { currentActionKeys } from "../../stores/ui";
import { PlusIcon, SearchIcon } from "../../ui/icons";
import { hasBlockingLayer } from "../../ui/topLayer";
import { useLayoutsStore } from "../layouts/controller";
import { acknowledgeLayoutMenuFocus, layoutMenu, useLayoutMenuPresentation } from "../layouts/presentation";
import { matchesLayoutSaveKey } from "../layouts/useLayoutSaveKey";
import { addWindow, closeWindow, workspaceRoom } from "../workspace/manage";
import { focusOpenWindow, matchesOpenWindow, type OpenWindowRow, pulseFrame, stepsAside, useOpenWindowDetails, useOpenWindows } from "../workspace/openWindows";
import { useElementSize } from "../workspace/size";
import { filterWindowKindGroups } from "../workspace/windowPalette";
import { arriveFrom } from "./arrival";
import { AddWindowPicker, blockedReason } from "./AddWindowPicker";
import { asideRow, boxOnPlane, cardShift, planeGeometry, planeTransform, type ScaledBox, stepKind, transformOnPlane } from "./geometry";
import { type LayoutEntry, LayoutCards, type OverviewCard, overviewCards } from "./LayoutCards";
import { OverviewWindow } from "./OverviewWindow";
import { type Flight, WindowFlight } from "./WindowFlight";
import "./overview.css";

const WHEEL_REST_MS = 420;
const WHEEL_MIN_DELTA = 8;
const FIRST_KIND: WindowKind = "chart";
const KEYS_OUTSIDE = "[data-layout-trigger]";

type Measured = Rect & { readonly layer: number };

const frameOf = (stage: HTMLElement, id: WindowId): HTMLElement | null =>
  stage.querySelector<HTMLElement>(`[data-canvas-window="${id}"], [data-dock-float="${id}"]`) ?? stage.querySelector<HTMLElement>(`[data-dock-window="${id}"]`);

function rectOnStage(stage: HTMLElement, element: HTMLElement): Measured {
  let x = 0;
  let y = 0;
  for (let at: HTMLElement | null = element; at && at !== stage; at = at.offsetParent as HTMLElement | null) {
    x += at.offsetLeft;
    y += at.offsetTop;
  }
  return { x, y, w: element.offsetWidth, h: element.offsetHeight, layer: Number(element.style.zIndex) || 0 };
}

const parkedRect = (kind: WindowKind): Measured => ({ x: 0, y: 0, ...WINDOW_KINDS[kind].defaultSize, layer: 0 });

function useWindowRects(stage: RefObject<HTMLElement | null>, rows: readonly OpenWindowRow[]): ReadonlyMap<WindowId, Measured> {
  const [rects, setRects] = useState<ReadonlyMap<WindowId, Measured>>(new Map());
  const size = useElementSize(stage);
  useLayoutEffect(() => {
    const measure = () => {
      const root = stage.current;
      if (!root) return;
      const next = new Map(rows.map((row) => {
        const element = row.status === "tab-hidden" ? null : frameOf(root, row.id);
        return [row.id, element ? rectOnStage(root, element) : parkedRect(row.kind)];
      }));
      setRects((now) => (JSON.stringify([...now]) === JSON.stringify([...next]) ? now : next));
    };
    measure();
    const frame = requestAnimationFrame(measure);
    return () => cancelAnimationFrame(frame);
  }, [stage, rows, size]);
  return rects;
}

export function WorkspaceOverview({ stage, plane }: { readonly stage: RefObject<HTMLDivElement | null>; readonly plane: RefObject<HTMLDivElement | null> }) {
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const picture = useRef<HTMLDivElement>(null);
  const pickerId = useId();
  const size = useElementSize(stage);
  const layout = useLayoutStore((s) => s.layout);
  const { layouts, phase } = useLayoutsStore();
  const { surface, focus } = useLayoutMenuPresentation();
  const naming = surface.kind === "menu" ? surface.naming : null;
  const view = useOpenWindows();
  const details = useOpenWindowDetails(view.rows, true);
  const rects = useWindowRects(stage, view.rows);

  const [browsedId, setBrowsedId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [picked, setPicked] = useState<{ readonly kind: WindowKind; readonly byHand: boolean } | null>(null);
  const [flight, setFlight] = useState<Flight | null>(null);

  const cards = useMemo(() => overviewCards(layouts, layout), [layouts, layout]);
  const currentIndex = cards.findIndex((card) => card.id === layout.id);
  const browsedIndex = cards.findIndex((card) => card.id === browsedId);
  const at = browsedIndex < 0 ? currentIndex : browsedIndex;
  const browsing = at !== currentIndex;

  const columns = filterWindowKindGroups(query);
  const typed = query.trim() !== "";
  const matchedIds = view.rows.filter((row) => matchesOpenWindow(row, details.get(row.id) ?? "", query)).map((row) => row.id);
  const firstMatch = typed ? matchedIds[0] ?? null : null;
  const noMatch = typed && firstMatch === null && columns.length === 0;
  const picking = !browsing && (pickerOpen || (typed && (columns.length > 0 || noMatch)));
  const pickedKind = picked && columns.some(({ kinds }) => kinds.includes(picked.kind)) ? picked.kind : columns.some(({ kinds }) => kinds.includes(FIRST_KIND)) ? FIRST_KIND : columns[0]?.kinds[0] ?? null;

  const geometry = useMemo(() => size && planeGeometry(size), [size]);
  const boxes = useMemo((): ReadonlyMap<WindowId, ScaledBox> => {
    if (!geometry || !size) return new Map();
    const aside = asideRow(size, geometry, view.rows.flatMap((row) => {
      const rect = stepsAside(row) ? rects.get(row.id) : undefined;
      return rect ? [{ id: row.id, rect }] : [];
    }));
    return new Map(view.rows.flatMap((row): [WindowId, ScaledBox][] => {
      const rect = rects.get(row.id);
      const box = aside.get(row.id) ?? (rect && boxOnPlane(rect, geometry));
      return box ? [[row.id, box]] : [];
    }));
  }, [geometry, size, view.rows, rects]);

  useLayoutEffect(() => {
    const element = plane.current;
    const root = stage.current;
    if (!element || !root || !geometry) return;
    element.style.transform = planeTransform(geometry, cardShift(currentIndex, at, geometry));
    element.toggleAttribute("data-browsed-away", browsing);
    for (const row of view.rows) {
      const frame = frameOf(root, row.id);
      const rect = rects.get(row.id);
      const box = boxes.get(row.id);
      if (!frame || frame.matches(".dock-group")) continue;
      frame.style.transform = stepsAside(row) && rect && box ? transformOnPlane(rect, box, geometry) : "";
    }
  }, [plane, stage, geometry, currentIndex, at, browsing, view.rows, rects, boxes]);

  useLayoutEffect(() => {
    const element = plane.current;
    return () => {
      if (!element) return;
      element.style.transform = "";
      element.removeAttribute("data-browsed-away");
      for (const frame of element.querySelectorAll<HTMLElement>("[data-canvas-window], [data-dock-float]")) frame.style.transform = "";
    };
  }, [plane]);

  useEffect(() => {
    if (focus === null || focus.target === "trigger") return;
    if (focus.target === "name") root.current?.querySelector<HTMLInputElement>(".ov-namer input")?.focus({ preventScroll: true });
    else input.current?.focus({ preventScroll: true });
    acknowledgeLayoutMenuFocus(focus.revision);
  }, [focus]);

  const closePicker = () => {
    setPickerOpen(false);
    setPicked(null);
    setQuery("");
    input.current?.focus({ preventScroll: true });
  };

  const browse = (index: number) => {
    const card = cards[index];
    if (!card) return;
    closePicker();
    setBrowsedId(card.id === layout.id ? null : card.id);
  };

  const enter = (card: OverviewCard) => {
    if (!geometry || phase === "busy") return;
    if (card.kind === "preset") {
      void arriveFrom(geometry, () => layoutMenu.createFromPreset(card.presetId));
      return;
    }
    if (useLayoutStore.getState().dirty) void layoutMenu.select(card.id);
    else void arriveFrom(geometry, () => layoutMenu.select(card.id));
  };

  const bringForward = (id: WindowId) => {
    layoutMenu.dismissMenu();
    focusOpenWindow(id);
  };

  const add = (kind: WindowKind, keepPicking: boolean) => {
    const blocked = blockedReason(kind, layout.windows);
    if (blocked) {
      useSelectionStore.getState().showToast(blocked);
      return;
    }
    const from = picture.current?.getBoundingClientRect();
    const origin = stage.current?.getBoundingClientRect();
    const id = addWindow(kind, workspaceRoom());
    if (id && from && origin) setFlight({ id, kind, from: { x: from.x - origin.x, y: from.y - origin.y, w: from.width, h: from.height } });
    else if (id) pulseFrame(id);
    if (keepPicking) input.current?.focus({ preventScroll: true });
    else closePicker();
  };

  const close = (row: OpenWindowRow) => {
    closeWindow(row.id, row.name);
    input.current?.focus({ preventScroll: true });
  };

  const pressEnter = (event: KeyboardEvent) => {
    event.preventDefault();
    if (browsing) enter(cards[at]!);
    else if (firstMatch !== null && !picked?.byHand) bringForward(firstMatch);
    else if (picking && pickedKind) add(pickedKind, event.shiftKey);
    else if (!typed) layoutMenu.leave();
  };

  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.isComposing || event.keyCode === 229 || hasBlockingLayer()) return;
    const target = event.target instanceof Element ? event.target : null;
    const inside = target !== null && root.current?.contains(target) === true;
    if (!inside && target !== document.body && !target?.closest(KEYS_OUTSIDE)) return;
    if (event.key === "Tab") return;
    event.stopPropagation();
    if (naming !== null) {
      if (event.key === "Escape") layoutMenu.cancelNaming();
      return;
    }
    if (matchesLayoutSaveKey(event)) {
      event.preventDefault();
      void layoutMenu.save();
      return;
    }
    const typing = isTypingTarget(event.target);
    if ((!typing || event.code === "Backquote" || event.ctrlKey || event.altKey) && matchHotkey(event, "desktop", currentActionKeys())?.kind === "overview") {
      event.preventDefault();
      layoutMenu.leave();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      if (picking || typed) closePicker();
      else layoutMenu.leave();
      return;
    }
    if (event.key === "Enter") {
      if (!(target instanceof HTMLButtonElement)) pressEnter(event);
      return;
    }
    if (!event.key.startsWith("Arrow")) return;
    if (picking) {
      event.preventDefault();
      const next = stepKind(columns, pickedKind, event.key);
      if (next) setPicked({ kind: next, byHand: true });
    } else if (!typed && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
      event.preventDefault();
      browse(at + (event.key === "ArrowRight" ? 1 : -1));
    }
  });

  useEffect(() => {
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  const lastWheel = useRef(0);
  const onWheel = useEffectEvent((event: WheelEvent) => {
    if (event.ctrlKey) return;
    event.preventDefault();
    if (picking || naming !== null) return;
    const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
    if (Math.abs(delta) < WHEEL_MIN_DELTA || event.timeStamp - lastWheel.current < WHEEL_REST_MS) return;
    lastWheel.current = event.timeStamp;
    browse(at + (delta > 0 ? 1 : -1));
  });

  useEffect(() => {
    const element = root.current;
    if (!element) return;
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, []);

  const pressBlank = () => {
    if (picking) closePicker();
    else if (browsing) setBrowsedId(null);
    else layoutMenu.leave();
  };

  const landing = flight && boxes.get(flight.id);
  const landingRect = flight && rects.get(flight.id);
  const openEntry = (entry: LayoutEntry) => enter({ kind: "saved", ...entry });

  return (
    <div ref={root} role="dialog" aria-label="작업 화면 펼쳐 보기" className="ov" data-workspace-overview="" data-picking={picking ? "" : undefined}>
      <button type="button" className="ov-blank" tabIndex={-1} aria-label="펼쳐 보기 닫기" onClick={pressBlank} />
      {geometry && size && <LayoutCards cards={cards} at={at} currentId={layout.id} geometry={geometry} stage={size} naming={naming} onBrowse={browse} onOpen={openEntry} onCreate={enter} />}
      {!browsing && view.rows.map((row) => {
        const box = boxes.get(row.id);
        if (!box) return null;
        return (
          <OverviewWindow
            key={row.id}
            row={row}
            box={box}
            layer={rects.get(row.id)?.layer ?? 0}
            detail={details.get(row.id) ?? ""}
            pinnable={view.mode === "canvas"}
            dimmed={typed && !matchedIds.includes(row.id)}
            matched={firstMatch === row.id}
            onOpen={() => bringForward(row.id)}
            onClose={() => close(row)}
          />
        );
      })}
      {flight && landing && landingRect && (
        <WindowFlight key={flight.id} flight={flight} box={landing} rect={landingRect} frame={stage.current && frameOf(stage.current, flight.id)} onLanded={() => { setFlight(null); pulseFrame(flight.id); }} />
      )}
      {!browsing && (
        <div className="ov-dock">
          {picking && (
            <AddWindowPicker
              id={pickerId}
              matching={columns}
              picked={pickedKind}
              query={query}
              windows={layout.windows}
              picture={picture}
              onPick={(kind) => setPicked({ kind, byHand: true })}
              onAdd={add}
            />
          )}
          <div className="ov-find" data-open={picking ? "" : undefined}>
            <SearchIcon size={16} />
            <input
              ref={input}
              type="text"
              autoFocus
              aria-label="창 찾기·더하기"
              placeholder="창 찾기·더하기"
              value={query}
              onPointerDown={() => setPickerOpen(true)}
              onChange={(event) => { setQuery(event.target.value); setPicked(null); }}
            />
            <button type="button" className="ov-add" aria-haspopup="menu" aria-expanded={picking} aria-controls={picking ? pickerId : undefined} aria-label="창 더하기" onClick={() => { if (picking) closePicker(); else { setPickerOpen(true); input.current?.focus({ preventScroll: true }); } }}>
              <PlusIcon size={16} />
              <span>창 더하기</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
