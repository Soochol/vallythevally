import { type RefObject, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import { LAYOUT_PRESETS } from "../../layout/presets";
import { matchHotkey } from "../../lib/hotkeys";
import { isTypingTarget } from "../../lib/typingTarget";
import { useLayoutStore } from "../../stores/layout";
import { currentActionKeys } from "../../stores/ui";
import { PlusIcon } from "../../ui/icons";
import { hasBlockingLayer } from "../../ui/topLayer";
import { useLayoutsStore, useServerCopy } from "../layouts/controller";
import { layoutArrangement } from "../layouts/layoutPreviewCache";
import { acknowledgeLayoutMenuFocus, layoutMenu, useLayoutMenuPresentation } from "../layouts/presentation";
import { matchesLayoutSaveKey } from "../layouts/useLayoutSaveKey";
import { useElementSize } from "../workspace/size";
import { arriveFrom } from "./arrival";
import { overviewGeometry, planeTransform } from "./geometry";
import { type LayoutEntry, layoutEntries } from "./layoutEntries";
import { LayoutNames } from "./LayoutNames";
import { ArrangementPicture, LayoutCaption, LayoutPicture } from "./LayoutScreen";
import "./overview.css";

const KEYS_OUTSIDE = "[data-layout-trigger]";
const DIGIT_KEY = /^[1-9]$/;

export function WorkspaceOverview({ stage, plane }: { readonly stage: RefObject<HTMLDivElement | null>; readonly plane: RefObject<HTMLDivElement | null> }) {
  const root = useRef<HTMLDivElement>(null);
  const size = useElementSize(stage);
  const layout = useLayoutStore((s) => s.layout);
  const { layouts, phase } = useLayoutsStore();
  const { surface, focus } = useLayoutMenuPresentation();
  const naming = surface.kind === "menu" ? surface.naming : null;
  const [pickedId, setPickedId] = useState(layout.id);

  const entries = useMemo(() => layoutEntries(layouts, layout), [layouts, layout]);
  const picked = entries.find((entry) => entry.id === pickedId) ?? entries.find((entry) => entry.id === layout.id)!;
  const at = entries.indexOf(picked);
  const away = picked.id !== layout.id;
  const [previewsServer, setPreviewsServer] = useState(false);
  const { copy: serverCopy } = useServerCopy();
  const serverArrangement = useMemo(() => serverCopy && layoutArrangement(serverCopy), [serverCopy]);
  const showsServer = previewsServer && !away && serverArrangement !== null;
  const covered = away || showsServer;
  const geometry = useMemo(() => size && overviewGeometry(size), [size]);

  useLayoutEffect(() => {
    const element = plane.current;
    if (!element || !geometry) return;
    element.style.transform = planeTransform(geometry.plane);
    element.toggleAttribute("data-browsed-away", covered);
  }, [plane, geometry, covered]);

  useLayoutEffect(() => {
    const element = plane.current;
    return () => {
      if (!element) return;
      element.style.transform = "";
      element.removeAttribute("data-browsed-away");
    };
  }, [plane]);

  const focusName = (id: string) =>
    root.current?.querySelector<HTMLElement>(`[data-layout-card="${id}"] .ov-name`)?.focus();

  const measured = geometry !== null;
  const focusPicked = useEffectEvent(() => { if (naming === null) focusName(picked.id); });
  useEffect(() => { if (measured) focusPicked(); }, [measured]);

  useEffect(() => {
    if (focus === null || focus.target === "trigger") return;
    if (focus.target === "name") root.current?.querySelector<HTMLInputElement>(".ov-namer input")?.focus({ preventScroll: true });
    else focusPicked();
    acknowledgeLayoutMenuFocus(focus.revision);
  }, [focus]);

  const pick = (id: string) => {
    if (naming !== null) return;
    setPickedId(id);
    setPreviewsServer(false);
    focusName(id);
  };

  const open = (entry: LayoutEntry) => {
    if (!geometry || naming !== null) return;
    if (entry.id === layout.id) {
      layoutMenu.leave();
      return;
    }
    if (phase === "busy") return;
    setPickedId(entry.id);
    void arriveFrom(geometry.plane, () => layoutMenu.select(entry.id));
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
    if (event.key === "Escape" || (!isTypingTarget(event.target) && matchHotkey(event, "desktop", currentActionKeys())?.kind === "overview")) {
      event.preventDefault();
      layoutMenu.leave();
      return;
    }
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const next = entries[at + (event.key === "ArrowDown" ? 1 : -1)];
      if (next) pick(next.id);
      return;
    }
    if (DIGIT_KEY.test(event.key)) {
      const entry = entries[Number(event.key) - 1];
      if (entry && !event.repeat) open(entry);
      return;
    }
    if (event.key === "Enter" && !(target instanceof HTMLButtonElement)) {
      event.preventDefault();
      open(picked);
    }
  });

  useEffect(() => {
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  return (
    <div ref={root} role="dialog" aria-label="작업 화면 펼쳐 보기" className="ov" data-workspace-overview="">
      <button type="button" className="ov-blank" tabIndex={-1} aria-label="펼쳐 보기 닫기" onClick={() => layoutMenu.leave()} />
      {geometry && size && (
        <>
          <div className="ov-side" style={{ left: geometry.names.x, width: geometry.names.w }}>
            <LayoutNames entries={entries} pickedId={picked.id} currentId={layout.id} naming={naming} onPick={pick} onOpen={open} />
            {LAYOUT_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                className="ov-new"
                data-layout-presets=""
                data-preset-id={preset.id}
                title={`${preset.name} 틀 · 창 ${preset.windows.length}`}
                disabled={phase === "busy" || naming !== null}
                onClick={() => { void arriveFrom(geometry.plane, () => layoutMenu.createFromPreset(preset.id)); }}
              >
                <PlusIcon size={16} />
                <span>새 레이아웃 만들기</span>
              </button>
            ))}
          </div>
          <button
            type="button"
            className="ov-screen"
            tabIndex={-1}
            data-away={covered ? "" : undefined}
            aria-label={away ? `${picked.name} 레이아웃 열기` : "지금 화면으로 돌아가기"}
            style={{ left: geometry.plane.x, top: geometry.plane.y, width: geometry.plane.w, height: geometry.plane.h }}
            onClick={() => open(picked)}
          >
            {entries.map((entry, index) => entry.id !== layout.id && Math.abs(index - at) <= 1 && (
              <LayoutPicture key={entry.id} entry={entry} currentId={layout.id} shown={entry.id === picked.id} plane={geometry.plane} stage={size} />
            ))}
            {serverArrangement && <ArrangementPicture id="server" arrangement={serverArrangement} shown={showsServer} plane={geometry.plane} stage={size} />}
          </button>
          <div className="ov-caption" style={{ left: geometry.plane.x, top: geometry.plane.y + geometry.plane.h, width: geometry.plane.w }}>
            {naming === null && <LayoutCaption entry={picked} current={!away} onServerPreview={setPreviewsServer} />}
          </div>
        </>
      )}
    </div>
  );
}
