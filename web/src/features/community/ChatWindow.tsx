import {
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  CHAT_WINDOW_DEFAULT_HEIGHT,
  CHAT_WINDOW_DEFAULT_WIDTH,
  type ChatWindowRect,
  useCommPanelStore,
} from "../../stores/commPanel";
import { CloseIcon } from "../../ui/icons";
import { ChatTab } from "./ChatTab";
import {
  CHAT_WINDOW_GAP,
  type ChatBounds,
  type ChatResizeCorner,
  clampChatWindowRect,
  defaultChatWindowRect,
  moveChatWindowRect,
  resizeChatWindowRect,
} from "./chatWindowGeometry";
import { shouldHandleCommunityEscape } from "./communityEscape";
import "./community.css";

const RESIZE_CORNERS: readonly ChatResizeCorner[] = ["nw", "ne", "sw", "se"];
const SIDE_SHEET_SELECTOR = ".comm-sheet";

type ActiveInteraction =
  | {
      readonly kind: "move";
      readonly pointerId: number;
      readonly startX: number;
      readonly startY: number;
      readonly startRect: ChatWindowRect;
      latestRect: ChatWindowRect;
    }
  | {
      readonly kind: "resize";
      readonly corner: ChatResizeCorner;
      readonly pointerId: number;
      readonly startX: number;
      readonly startY: number;
      readonly startRect: ChatWindowRect;
      latestRect: ChatWindowRect;
    };

export interface ChatWindowProps {
  readonly containerRef: RefObject<HTMLElement | null>;
}

function measureChatBounds(container: HTMLElement | null): ChatBounds {
  if (container === null) {
    return {
      left: CHAT_WINDOW_GAP,
      top: CHAT_WINDOW_GAP,
      right: CHAT_WINDOW_GAP + CHAT_WINDOW_DEFAULT_WIDTH,
      bottom: CHAT_WINDOW_GAP + CHAT_WINDOW_DEFAULT_HEIGHT,
    };
  }
  const bodyRect = container.getBoundingClientRect();
  const sheet = container.querySelector<HTMLElement>(SIDE_SHEET_SELECTOR);
  const sheetRect = sheet !== null ? sheet.getBoundingClientRect() : null;
  const maxRight = Math.max(CHAT_WINDOW_GAP, bodyRect.width - CHAT_WINDOW_GAP);
  const right =
    sheetRect !== null && sheetRect.width > 0
      ? Math.max(CHAT_WINDOW_GAP, Math.min(maxRight, sheetRect.left - bodyRect.left - CHAT_WINDOW_GAP))
      : maxRight;
  const bottom = Math.max(CHAT_WINDOW_GAP, bodyRect.height - CHAT_WINDOW_GAP);
  return {
    left: CHAT_WINDOW_GAP,
    top: CHAT_WINDOW_GAP,
    right,
    bottom,
  };
}

function sameBounds(a: ChatBounds, b: ChatBounds): boolean {
  return a.left === b.left && a.top === b.top && a.right === b.right && a.bottom === b.bottom;
}

export function ChatWindow({ containerRef }: ChatWindowProps) {
  const chatRect = useCommPanelStore((s) => s.chatRect);
  const setChatRect = useCommPanelStore((s) => s.setChatRect);
  const closeChat = useCommPanelStore((s) => s.closeChat);

  const windowRef = useRef<HTMLElement | null>(null);
  const [bounds, setBounds] = useState<ChatBounds>(() => measureChatBounds(containerRef.current));
  const boundsRef = useRef<ChatBounds>(bounds);
  const [draftRect, setDraftRect] = useState<ChatWindowRect | null>(null);
  const [dragging, setDragging] = useState(false);
  const interactionRef = useRef<ActiveInteraction | null>(null);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (container === null) return;

    const syncBounds = () => {
      const next = measureChatBounds(container);
      boundsRef.current = next;
      setBounds((prev) => (sameBounds(prev, next) ? prev : next));
    };

    syncBounds();

    let observedSheet: HTMLElement | null = null;
    const resizeObserver = typeof ResizeObserver !== "undefined" ? new ResizeObserver(syncBounds) : null;
    resizeObserver?.observe(container);

    const syncSheetObserver = () => {
      const sheet = container.querySelector<HTMLElement>(SIDE_SHEET_SELECTOR);
      if (sheet === observedSheet) return;
      if (observedSheet !== null) {
        resizeObserver?.unobserve(observedSheet);
      }
      observedSheet = sheet;
      if (observedSheet !== null) {
        resizeObserver?.observe(observedSheet);
      }
      syncBounds();
    };

    syncSheetObserver();

    const mutationObserver =
      typeof MutationObserver !== "undefined"
        ? new MutationObserver(() => {
            syncSheetObserver();
          })
        : null;
    mutationObserver?.observe(container, { childList: true, subtree: false });

    window.addEventListener("resize", syncBounds);

    return () => {
      window.removeEventListener("resize", syncBounds);
      mutationObserver?.disconnect();
      resizeObserver?.disconnect();
    };
  }, [containerRef]);

  useEffect(() => {
    const node = windowRef.current;
    if (node === null) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!shouldHandleCommunityEscape(event)) return;
      event.preventDefault();
      event.stopPropagation();
      closeChat();
    };
    node.addEventListener("keydown", onKeyDown);
    return () => node.removeEventListener("keydown", onKeyDown);
  }, [closeChat]);

  const rect =
    draftRect !== null
      ? clampChatWindowRect(draftRect, bounds)
      : clampChatWindowRect(chatRect ?? defaultChatWindowRect(bounds), bounds);

  const onHeaderPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    if (event.target instanceof Element && event.target.closest("button, a, input") !== null) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    interactionRef.current = {
      kind: "move",
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startRect: rect,
      latestRect: rect,
    };
    setDragging(true);
    setDraftRect(rect);
  };

  const onResizePointerDown = (corner: ChatResizeCorner) => (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    interactionRef.current = {
      kind: "resize",
      corner,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startRect: rect,
      latestRect: rect,
    };
    setDragging(true);
    setDraftRect(rect);
  };

  const onInteractionMove = (event: ReactPointerEvent<HTMLElement>) => {
    const active = interactionRef.current;
    if (active === null || active.pointerId !== event.pointerId) return;
    const dx = event.clientX - active.startX;
    const dy = event.clientY - active.startY;
    const currentBounds = boundsRef.current;
    const next =
      active.kind === "move"
        ? moveChatWindowRect(active.startRect, dx, dy, currentBounds)
        : resizeChatWindowRect(active.startRect, active.corner, dx, dy, currentBounds);
    active.latestRect = next;
    setDraftRect(next);
  };

  const onInteractionEnd = (event: ReactPointerEvent<HTMLElement>) => {
    const active = interactionRef.current;
    if (active === null || active.pointerId !== event.pointerId) return;
    const finalRect = clampChatWindowRect(active.latestRect, boundsRef.current);
    const changed =
      finalRect.x !== active.startRect.x ||
      finalRect.y !== active.startRect.y ||
      finalRect.width !== active.startRect.width ||
      finalRect.height !== active.startRect.height;
    interactionRef.current = null;
    setDragging(false);
    setDraftRect(null);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (changed) {
      setChatRect(finalRect);
    }
  };

  return (
    <section
      ref={windowRef}
      className="comm-chat-window phone:hidden"
      style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }}
      aria-label="채팅 창"
      data-testid="chat-window"
      data-dragging={dragging ? "true" : undefined}
    >
      <header
        className="comm-chat-window-header"
        data-testid="chat-window-head"
        onPointerDown={onHeaderPointerDown}
        onPointerMove={onInteractionMove}
        onPointerUp={onInteractionEnd}
        onPointerCancel={onInteractionEnd}
        onLostPointerCapture={onInteractionEnd}
      >
        <h3 className="comm-chat-window-title">채팅</h3>
        <button
          type="button"
          className="icon-btn"
          aria-label="채팅 창 닫기"
          title="닫기 (Esc)"
          onClick={closeChat}
        >
          <CloseIcon size={14} />
        </button>
      </header>
      <div className="comm-chat-window-body">
        <ChatTab />
      </div>
      {RESIZE_CORNERS.map((corner) => (
        <div
          key={corner}
          className={`comm-chat-resize comm-chat-resize-${corner}`}
          data-testid={`chat-window-resize-${corner}`}
          aria-label="채팅 창 크기 조절"
          onPointerDown={onResizePointerDown(corner)}
          onPointerMove={onInteractionMove}
          onPointerUp={onInteractionEnd}
          onPointerCancel={onInteractionEnd}
          onLostPointerCapture={onInteractionEnd}
        />
      ))}
    </section>
  );
}
