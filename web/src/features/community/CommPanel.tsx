import { type KeyboardEvent, type PointerEvent, useEffect, useRef } from "react";
import {
  COMM_PANEL_MAX_WIDTH,
  COMM_PANEL_MIN_WIDTH,
  type CommPanelTab,
  useCommPanelStore,
} from "../../stores/commPanel";
import { CloseIcon } from "../../ui/icons";
import { formatBadgeCount } from "./badgeCount";
import { ChatTab } from "./ChatTab";
import { NewsTab } from "./NewsTab";
import { SymbolNotesTab } from "./SymbolNotesTab";
import "./community.css";

export interface CommPanelProps {
  readonly layer: "workspace" | "page";
}

export function CommPanel({ layer }: CommPanelProps) {
  const open = useCommPanelStore((s) => s.open);
  const tab = useCommPanelStore((s) => s.tab);
  const width = useCommPanelStore((s) => s.width);
  const unreadChat = useCommPanelStore((s) => s.unreadChat);
  const unreadNews = useCommPanelStore((s) => s.unreadNews);
  const chatBadgeMuted = useCommPanelStore((s) => s.chatBadgeMuted);
  const openTab = useCommPanelStore((s) => s.openTab);
  const close = useCommPanelStore((s) => s.close);
  const setWidth = useCommPanelStore((s) => s.setWidth);

  const dragging = useRef<{ startX: number; startWidth: number } | null>(null);

  useEffect(() => {
    if (open && layer === "page" && tab === "symbol") {
      openTab("chat");
    }
  }, [layer, open, openTab, tab]);

  if (!open) return null;

  const activeTab: CommPanelTab = layer === "page" && tab === "symbol" ? "chat" : tab;

  const tabs: readonly { readonly id: CommPanelTab; readonly label: string; readonly count?: number }[] =
    layer === "workspace"
      ? [
          { id: "symbol", label: "이 종목" },
          { id: "chat", label: "채팅", count: !chatBadgeMuted && unreadChat > 0 ? unreadChat : undefined },
          { id: "news", label: "소식", count: unreadNews > 0 ? unreadNews : undefined },
        ]
      : [
          { id: "chat", label: "채팅", count: !chatBadgeMuted && unreadChat > 0 ? unreadChat : undefined },
          { id: "news", label: "소식", count: unreadNews > 0 ? unreadNews : undefined },
        ];

  const onResizePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragging.current = { startX: event.clientX, startWidth: width };
  };

  const onResizePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (dragging.current === null) return;
    const delta = dragging.current.startX - event.clientX;
    setWidth(dragging.current.startWidth + delta);
  };

  const onResizePointerUp = (event: PointerEvent<HTMLDivElement>) => {
    if (dragging.current === null) return;
    dragging.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const onResizeKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      setWidth(width + 20);
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      setWidth(width - 20);
    }
  };

  return (
    <aside
      className="comm-panel"
      style={{ width }}
      aria-label="소통 판"
      data-testid="comm-panel"
    >
      <div
        className="comm-panel-resize"
        data-testid="comm-panel-resize"
        role="separator"
        aria-orientation="vertical"
        aria-label="소통 판 폭 조절"
        aria-valuenow={width}
        aria-valuemin={COMM_PANEL_MIN_WIDTH}
        aria-valuemax={COMM_PANEL_MAX_WIDTH}
        tabIndex={0}
        onPointerDown={onResizePointerDown}
        onPointerMove={onResizePointerMove}
        onPointerUp={onResizePointerUp}
        onPointerCancel={onResizePointerUp}
        onKeyDown={onResizeKeyDown}
      />
      <div className="comm-panel-inner">
        <header className="comm-panel-bar">
          <div className="comm-panel-tabs" role="tablist" aria-label="소통 판 탭">
            {tabs.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={activeTab === item.id}
                className="comm-panel-tab"
                onClick={() => openTab(item.id)}
              >
                <span>{item.label}</span>
                {item.count !== undefined && (
                  <span className="comm-panel-badge num">{formatBadgeCount(item.count)}</span>
                )}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="icon-btn"
            aria-label="소통 판 닫기"
            onClick={close}
          >
            <CloseIcon size={14} />
          </button>
        </header>

        <div className="comm-panel-content" role="tabpanel">
          {activeTab === "symbol" && <SymbolNotesTab />}
          {activeTab === "chat" && <ChatTab />}
          {activeTab === "news" && <NewsTab />}
        </div>
      </div>
    </aside>
  );
}
