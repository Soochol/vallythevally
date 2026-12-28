import { type PointerEvent, useEffect, useEffectEvent, useId, useRef, useState } from "react";
import { DialogFrame } from "../../ui/DialogParts";
import { Icon, UndoIcon } from "../../ui/icons";
import { type Box, type Point, spanOf } from "./box";
import { type ChatPicture, INK_COLORS, type Mark } from "./chatPicture";
import { PictureCanvas } from "./PictureCanvas";

type Tool = "crop" | "arrow" | "pen" | "cover";

const TOOLS: readonly { readonly tool: Tool; readonly label: string; readonly path: string; readonly hint: string }[] = [
  { tool: "crop", label: "자르기", path: "M7 3v14h14M3 7h14v14", hint: "남길 곳을 끌어서 고르세요" },
  { tool: "arrow", label: "화살표", path: "M5 19 19 5M10 5h9v9", hint: "가리킬 곳까지 끄세요" },
  { tool: "pen", label: "펜", path: "m5 19 1-4L16 5l3 3L9 18z", hint: "그림 위에 그리세요" },
  { tool: "cover", label: "가리기", path: "M4 8h16v8H4zM4 12h16", hint: "가릴 곳을 끌어서 덮으세요. 받는 사람은 되살릴 수 없습니다" },
];

const MIN_CROP_PX = 16;
const MIN_MARK_PX = 4;
const ROOM = { width: 96, height: 190 } as const;
const PHONE_WIDTH = 768;

interface Stroke {
  readonly from: Point;
  readonly to: Point;
  readonly points: readonly Point[];
}

export interface PictureEditorProps {
  readonly picture: ChatPicture;
  readonly startWithCrop: boolean;
  readonly onDone: (picture: ChatPicture) => void;
  readonly onClose: () => void;
}

function useViewport() {
  const [size, setSize] = useState({ width: window.innerWidth, height: window.innerHeight });
  useEffect(() => {
    const update = () => setSize({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);
  return size;
}

export function PictureEditor({ picture, startWithCrop, onDone, onClose }: PictureEditorProps) {
  const titleId = useId();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const viewport = useViewport();
  const [current, setCurrent] = useState(picture);
  const [past, setPast] = useState<readonly ChatPicture[]>([]);
  const [tool, setTool] = useState<Tool>(startWithCrop ? "crop" : "arrow");
  const [color, setColor] = useState<string>(INK_COLORS[0].value);
  const [stroke, setStroke] = useState<Stroke | null>(null);

  const markOf = ({ from, to, points }: Stroke): Mark =>
    tool === "cover" ? { kind: "cover", box: spanOf(from, to) } : tool === "pen" ? { kind: "pen", points, color } : { kind: "arrow", from, to, color };

  const pointOf = (event: PointerEvent): Point => {
    const box = canvasRef.current!.getBoundingClientRect();
    const { crop } = current;
    return {
      x: crop.x + (Math.min(box.width, Math.max(0, event.clientX - box.left)) / box.width) * crop.width,
      y: crop.y + (Math.min(box.height, Math.max(0, event.clientY - box.top)) / box.height) * crop.height,
    };
  };

  const finish = () => {
    if (stroke === null) return;
    setStroke(null);
    const box = spanOf(stroke.from, stroke.to);
    const least = (tool === "crop" ? MIN_CROP_PX : MIN_MARK_PX) * current.unit;
    if (tool === "crop" ? box.width < least || box.height < least : box.width < least && box.height < least && stroke.points.length < 3) return;
    setPast([...past, current]);
    setCurrent(tool === "crop" ? { ...current, crop: box } : { ...current, marks: [...current.marks, markOf(stroke)] });
  };

  const undo = () => {
    const previous = past.at(-1);
    if (previous === undefined) return;
    setCurrent(previous);
    setPast(past.slice(0, -1));
  };

  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
      event.preventDefault();
      event.stopPropagation();
      undo();
    } else if (event.key === "Enter" && !(event.target instanceof HTMLButtonElement)) {
      event.preventDefault();
      event.stopPropagation();
      onDone(current);
    }
  });

  useEffect(() => {
    const listening = new AbortController();
    window.addEventListener("keydown", (event) => onKeyDown(event), { capture: true, signal: listening.signal });
    return () => listening.abort();
  }, []);

  const shown = stroke !== null && tool !== "crop" ? { ...current, marks: [...current.marks, markOf(stroke)] } : current;
  const cropping: Box | null = stroke !== null && tool === "crop" ? spanOf(stroke.from, stroke.to) : null;
  const percent = (value: number, whole: number) => `${(value / whole) * 100}%`;
  const phone = viewport.width < PHONE_WIDTH;
  const hint = TOOLS.find((item) => item.tool === tool)!.hint;

  return (
    <DialogFrame labelledBy={titleId} width="w-auto" onClose={onClose} panelClassName="cap-editor">
      <div className="cap-editor-body">
        <h2 id={titleId} className="sr-only">그림 다듬기</h2>
        <div className="cap-tools">
          <div className="cap-tool-set" role="group" aria-label="다듬는 방법">
            {TOOLS.map((item) => (
              <button key={item.tool} type="button" className="cap-tool" aria-label={item.label} aria-pressed={tool === item.tool} onClick={() => setTool(item.tool)}>
                <Icon size={16} path={item.path} />
                <span>{item.label}</span>
              </button>
            ))}
          </div>
          {(tool === "arrow" || tool === "pen") && (
            <div className="cap-colors" role="group" aria-label="선 색">
              {INK_COLORS.map((ink) => (
                <button key={ink.value} type="button" aria-label={ink.name} aria-pressed={color === ink.value} onClick={() => setColor(ink.value)}>
                  <i style={{ background: ink.value }} />
                </button>
              ))}
            </div>
          )}
          <div className="cap-ends">
            <button type="button" className="cap-tool" aria-label="되돌리기" title="되돌리기 (Ctrl+Z)" disabled={past.length === 0} onClick={undo}>
              <UndoIcon size={16} />
            </button>
            <button type="button" className="cap-tool" onClick={onClose}>취소</button>
            <button type="button" className="btn-primary" onClick={() => onDone(current)}>완료</button>
          </div>
        </div>
        <div className="cap-canvas">
          <div
            className="cap-stage"
            data-testid="picture-stage"
            onPointerDown={(event) => {
              if (event.button !== 0) return;
              event.stopPropagation();
              event.currentTarget.setPointerCapture(event.pointerId);
              const point = pointOf(event);
              setStroke({ from: point, to: point, points: [point] });
            }}
            onPointerMove={(event) => {
              if (stroke === null) return;
              const point = pointOf(event);
              setStroke({ ...stroke, to: point, points: tool === "pen" ? [...stroke.points, point] : stroke.points });
            }}
            onPointerUp={finish}
            onPointerCancel={() => setStroke(null)}
          >
            <PictureCanvas ref={canvasRef} picture={shown} maxWidth={viewport.width - (phone ? 24 : ROOM.width)} maxHeight={viewport.height * (phone ? 0.55 : 1) - (phone ? 0 : ROOM.height)} maxScale={2} />
            {cropping !== null && (
              <i
                className="cap-crop"
                style={{
                  left: percent(cropping.x - current.crop.x, current.crop.width),
                  top: percent(cropping.y - current.crop.y, current.crop.height),
                  width: percent(cropping.width, current.crop.width),
                  height: percent(cropping.height, current.crop.height),
                }}
              />
            )}
          </div>
        </div>
        <p className="cap-tool-hint">
          {hint}
          {startWithCrop && tool === "crop" && ". 계좌가 보이면 가리기로 덮으세요"}
        </p>
      </div>
    </DialogFrame>
  );
}
