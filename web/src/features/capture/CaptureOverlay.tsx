import { useQueryClient } from "@tanstack/react-query";
import { type KeyboardEvent, type PointerEvent, useRef, useState } from "react";
import { CloseIcon, Icon, ImageIcon, MonitorIcon } from "../../ui/icons";
import { Popover } from "../../ui/Popover";
import { type Box, type Point, snapTo, spanOf } from "./box";
import { type CaptureTarget, captureTargets, targetAt, targetHolding } from "./captureTargets";
import { canGrabScreen, type ChatPicture, pictureOfScreen } from "./chatPicture";
import { takeScreenPicture } from "./screenPicture";

type Mode = "window" | "area";

const MIN_REGION_PX = 8;
const SNAP_PX = 9;
const HINT_GAP_PX = 14;
const HINT_ROOM = { x: 190, y: 120 } as const;
const HINT_ABOVE_PX = 42;

let lastMode: Mode = "window";

export interface CaptureOverlayProps {
  readonly onTake: (picture: ChatPicture, from: Box) => void;
  readonly onOtherScreen: () => void;
  readonly onFile: () => void;
  readonly onFail: () => void;
  readonly onClose: () => void;
}

const styleOf = (box: Box) => ({ left: box.x, top: box.y, width: box.width, height: box.height });

function hintPlace({ x, y }: Point) {
  const top = y > window.innerHeight - HINT_ROOM.y ? y - HINT_ABOVE_PX : y + HINT_GAP_PX;
  return x > window.innerWidth - HINT_ROOM.x ? { top, right: window.innerWidth - x + HINT_GAP_PX } : { top, left: x + HINT_GAP_PX };
}

export function CaptureOverlay({ onTake, onOtherScreen, onFile, onFail, onClose }: CaptureOverlayProps) {
  const queryClient = useQueryClient();
  const layerRef = useRef<HTMLDivElement>(null);
  const [targets] = useState(() => captureTargets(queryClient));
  const [mode, setMode] = useState<Mode>(() => (targets.length === 0 ? "area" : lastMode));
  const [target, setTarget] = useState<CaptureTarget | null>(null);
  const [cursor, setCursor] = useState<Point | null>(null);
  const [from, setFrom] = useState<Point | null>(null);
  const [region, setRegion] = useState<Box | null>(null);
  const [taking, setTaking] = useState(false);

  const changeMode = (next: Mode) => {
    lastMode = next;
    setMode(next);
    setTarget(null);
    setCursor(null);
  };

  const snapped = (event: PointerEvent): Point => ({
    x: snapTo(event.clientX, targets.flatMap(({ box }) => [box.x, box.x + box.width]), SNAP_PX),
    y: snapTo(event.clientY, targets.flatMap(({ box }) => [box.y, box.y + box.height]), SNAP_PX),
  });

  const take = async (box: Box, only: CaptureTarget | null) => {
    setTaking(true);
    try {
      const shot = await takeScreenPicture(box, only?.element ?? null);
      const named = only ?? targetHolding(targets, box);
      onTake(pictureOfScreen(shot, named ?? { name: "고른 영역", symbolToken: null }), box);
    } catch {
      onFail();
    }
  };

  const onPointerMove = (event: PointerEvent) => {
    if (taking) return;
    const point = snapped(event);
    if (from !== null) {
      const next = spanOf(from, point);
      if (next.width < MIN_REGION_PX || next.height < MIN_REGION_PX) return;
      if (mode === "window") changeMode("area");
      setCursor(null);
      setRegion(next);
    } else if (mode === "area") setCursor(point);
    else setTarget(targetAt(targets, { x: event.clientX, y: event.clientY }));
  };

  const onPointerUp = () => {
    if (from === null) return;
    setFrom(null);
    if (region !== null) void take(region, null);
    else if (mode === "window" && target !== null) void take(target.box, target);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (taking || event.nativeEvent.isComposing) return;
    if (event.key.startsWith("Arrow") && targets.length > 0) {
      event.preventDefault();
      layerRef.current?.focus();
      if (mode === "area") changeMode("window");
      const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : -1;
      const now = target === null ? (step === 1 ? -1 : 0) : targets.indexOf(target);
      setTarget(targets[(now + step + targets.length) % targets.length]!);
    } else if (event.key === "Enter" && event.target === layerRef.current && target !== null) {
      event.preventDefault();
      void take(target.box, target);
    }
  };

  const lit = region ?? target?.box ?? null;
  return (
    <Popover
      panelRef={layerRef}
      focus
      role="dialog"
      aria-label="캡처할 곳 고르기"
      className="cap-layer"
      data-testid="capture-layer"
      data-mode={mode}
      data-taking={taking ? "" : undefined}
      onClose={(reason) => {
        if (reason === "escape" && !taking) onClose();
      }}
      onKeyDown={onKeyDown}
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
        if (!taking) onClose();
      }}
      onPointerDown={(event) => {
        if (event.button !== 0 || taking) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        setFrom(snapped(event));
        setRegion(null);
      }}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={() => {
        setFrom(null);
        setRegion(null);
      }}
    >
      <div className="cap-hole" data-empty={lit === null ? "" : undefined} data-drawn={region === null ? undefined : ""} style={lit === null ? undefined : styleOf(lit)}>
        {region === null && target !== null && (
          <span className="cap-name" aria-live="polite">
            {target.name}
            {target.hidesAmounts && <small>수량과 금액은 가립니다</small>}
          </span>
        )}
      </div>
      {cursor !== null && (
        <>
          <i className="cap-line" data-axis="x" style={{ left: cursor.x }} />
          <i className="cap-line" data-axis="y" style={{ top: cursor.y }} />
          <span className="cap-hint" style={hintPlace(cursor)}>끌어서 고르세요</span>
        </>
      )}
      <div className="cap-bar" onPointerDown={(event) => event.stopPropagation()} onPointerMove={(event) => { if (from === null) { event.stopPropagation(); setCursor(null); } }}>
        <div className="cap-modes" role="group" aria-label="고르는 방법">
          <button type="button" aria-pressed={mode === "window"} disabled={targets.length === 0} onClick={() => changeMode("window")}>
            <Icon size={16} path="M4 5h16v14H4zM4 9h16" />창
          </button>
          <button type="button" aria-pressed={mode === "area"} onClick={() => changeMode("area")}>
            <Icon size={16} path="M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4" />영역
          </button>
        </div>
        {canGrabScreen() && (
          <button type="button" onClick={onOtherScreen}>
            <MonitorIcon size={16} />다른 화면
          </button>
        )}
        <button type="button" onClick={onFile}>
          <ImageIcon size={16} />그림 파일
        </button>
        <button type="button" aria-label="취소" title="취소 (Esc · 우클릭)" onClick={onClose}>
          <CloseIcon size={14} />
        </button>
      </div>
    </Popover>
  );
}
