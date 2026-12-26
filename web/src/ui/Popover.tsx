import { createContext, type HTMLAttributes, type RefObject, useCallback, useContext, useEffect, useLayoutEffect, useRef } from "react";
import { mountLayer } from "./topLayer";
import type { Placement, Rect } from "./position";

type EscapeHandler = () => boolean | void;
type RegisterEscape = (handler: EscapeHandler) => () => void;

const LayerEscapeContext = createContext<RegisterEscape | null>(null);

export function useLayerEscape(enabled: boolean, onEscape: EscapeHandler) {
  const register = useContext(LayerEscapeContext);
  const handler = useRef(onEscape);
  handler.current = onEscape;

  useEffect(() => {
    if (!enabled) return;
    if (register) return register(() => handler.current());
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || event.keyCode === 229) return;
      if (handler.current() === false) return;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [enabled, register]);
}

interface Props extends HTMLAttributes<HTMLDivElement> {
  panelRef?: RefObject<HTMLDivElement | null>;
  isInside?(target: Node): boolean;
  releasesClick?(target: Node): boolean;
  anchor?: RefObject<HTMLElement | null>;
  focusTarget?: RefObject<HTMLElement | null>;
  point?: { x: number; y: number };
  anchorRect?: () => Rect | undefined;
  placement?: Placement;
  focus?: boolean;
  restoreFocus?: boolean;
  dismiss?: boolean;
  follow?: boolean;
  minTop?(): number;
  backdrop?: boolean;
  blockChartKeys?: boolean;
  consumeOutside?: boolean;
  solid?: boolean;
  settings?: boolean;
  sharesParentEscape?: boolean;
  onClose(reason: "escape" | "outside"): void;
}
export function Popover({ panelRef, isInside, releasesClick, anchor, focusTarget, point, anchorRect, placement, focus, restoreFocus, dismiss, follow, minTop, backdrop, blockChartKeys, consumeOutside, solid, settings, sharesParentEscape = false, onClose, className = "", ...props }: Props) {
  const parentEscape = useContext(LayerEscapeContext);
  const localPanel = useRef<HTMLDivElement>(null);
  const panel = panelRef ?? localPanel;
  const opener = useRef(typeof document !== "undefined" && document.activeElement instanceof HTMLElement ? document.activeElement : null);
  const close = useRef(onClose); close.current = onClose;
  const escapeHandlers = useRef<EscapeHandler[]>([]);
  const registerEscape = useCallback<RegisterEscape>((handler) => {
    escapeHandlers.current.push(handler);
    return () => {
      const index = escapeHandlers.current.lastIndexOf(handler);
      if (index >= 0) escapeHandlers.current.splice(index, 1);
    };
  }, []);
  const initial = useRef({ isInside, releasesClick, anchor, focusTarget, point, anchorRect, placement, focus, restoreFocus, dismiss, follow, minTop, backdrop, blockChartKeys, consumeOutside });
  useLayoutEffect(() => {
    const node = panel.current;
    if (!node) return;
    const config = initial.current;
    const point = config.point;
    return mountLayer(node, {
      ...config,
      trigger: config.anchor?.current,
      focusTarget: config.focusTarget?.current ?? config.anchor?.current ?? opener.current,
      anchor: config.anchorRect ?? (point ? () => ({ left: point.x, right: point.x, top: point.y, bottom: point.y }) : () => config.anchor?.current?.getBoundingClientRect()),
      onClose: (reason) => {
        if (reason === "escape") {
          for (let i = escapeHandlers.current.length - 1; i >= 0; i -= 1) {
            if (escapeHandlers.current[i]!() !== false) return;
          }
        }
        close.current(reason);
      },
    });
  }, []);
  return (
    <LayerEscapeContext.Provider value={sharesParentEscape && parentEscape ? parentEscape : registerEscape}>
      <div ref={panel} popover="manual" tabIndex={-1} data-solid={solid ? "" : undefined} data-settings={settings ? "" : undefined} className={`ui-popover ${className}`} {...props} />
    </LayerEscapeContext.Provider>
  );
}
