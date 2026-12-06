import { type KeyboardEvent, type MouseEvent, useId, useRef, useState } from "react";
import { MAX_WINDOWS } from "../../layout/kinds";
import { chartWindows, useLayoutStore } from "../../stores/layout";
import { layoutCommands } from "../layouts/controller";
import { useOverlapCount } from "../layouts/useOverlapCount";
import { CloseIcon, Icon, PinIcon, TidyIcon } from "../icons";
import { Popover } from "../overlay/Popover";
import { belowTopbar } from "../overlay/position";
import { Kbd } from "../ui/Kbd";
import { rovingTarget } from "../ui/roving";
import { KIND_ICONS } from "./kindIcons";
import { closeWindow, LAST_CHART_REASON } from "./manage";
import { focusOpenWindow, openWindowsLabel, statusLabel, toggleOpenWindowPin, useOpenWindowDetails, useOpenWindows, type OpenWindowRow } from "./openWindows";
import { matchesWindowKind } from "./windowPalette";

const SEARCH_THRESHOLD = 8;
const ROW_MAIN_SELECTOR = "[data-open-window-main]";

const WindowsIcon = ({ size = 15 }: { size?: number }) => (
  <Icon size={size} path="M4 6h12v10H4zM8 16v3h12V9h-4" />
);

function matches(row: OpenWindowRow, subtitle: string, rawQuery: string): boolean {
  const query = rawQuery.trim().toLowerCase();
  if (query === "") return true;
  return matchesWindowKind(row.kind, query) || row.name.toLowerCase().includes(query) || subtitle.toLowerCase().includes(query);
}

export function OpenWindowsMenu() {
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const armedAction = useRef<HTMLButtonElement | null>(null);
  const descBaseId = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const view = useOpenWindows();
  const details = useOpenWindowDetails(view.rows, open);
  const overlaps = useOverlapCount();
  const lastChart = useLayoutStore((s) => chartWindows(s.layout).length <= 1);
  const warned = view.warnedCount > 0;
  const searchable = view.rows.length >= SEARCH_THRESHOLD;
  const rows = view.rows.filter((row) => matches(row, details.get(row.id) ?? "", query));

  const close = () => {
    setOpen(false);
    setQuery("");
  };

  const consumeArmedAction = (event: MouseEvent<HTMLButtonElement>): boolean => {
    const armed = armedAction.current;
    armedAction.current = null;
    return event.detail === 0 || armed === event.currentTarget;
  };

  const closeRow = (row: OpenWindowRow, index: number) => {
    const neighborId = (rows[index + 1] ?? rows[index - 1])?.id ?? null;
    closeWindow(row.id, row.name);
    setTimeout(() => {
      const active = document.activeElement;
      if (active !== null && active !== document.body && panel.current?.contains(active)) return;
      const neighbor = neighborId === null ? null : panel.current?.querySelector<HTMLElement>(`[data-window-row="${neighborId}"] ${ROW_MAIN_SELECTOR}`);
      (neighbor ?? trigger.current)?.focus({ preventScroll: true });
    }, 0);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    event.stopPropagation();
    if (event.nativeEvent.isComposing) return;
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    const mains = [...(panel.current?.querySelectorAll<HTMLButtonElement>(ROW_MAIN_SELECTOR) ?? [])];
    const current = mains.findIndex((item) => item === document.activeElement);
    const next = rovingTarget(mains.map((item) => item.disabled), current, event.key);
    if (next === null) return;
    event.preventDefault();
    const target = mains[next];
    target?.focus({ preventScroll: true });
    target?.scrollIntoView?.({ block: "nearest" });
  };

  return (
    <div className="ow">
      <button
        ref={trigger}
        type="button"
        className="ow-chip"
        aria-label={openWindowsLabel(view)}
        title="열린 창"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => (open ? close() : setOpen(true))}
      >
        <WindowsIcon />
        <span className="ow-chip-text max-xl:hidden">열린 창</span>
        <span className="ow-chip-count">{view.rows.length}</span>
        {warned && <span className="ow-chip-warn" aria-hidden="true" />}
      </button>
      {open && (
        <Popover
          panelRef={panel}
          anchor={trigger}
          focusTarget={trigger}
          minTop={belowTopbar}
          role="dialog"
          aria-label="열린 창"
          className="ow-pop"
          onClose={close}
          onKeyDown={handleKeyDown}
        >
          <div className="ow-head">
            <span className="ow-title">열린 창</span>
            <span className="ow-count">{view.rows.length} / {MAX_WINDOWS}</span>
          </div>
          {searchable && (
            <input
              type="text"
              className="ow-search"
              aria-label="열린 창 찾기"
              placeholder="이름·종목으로 찾기"
              value={query}
              autoFocus
              onChange={(event) => setQuery(event.target.value)}
            />
          )}
          <ul
            className="ow-list"
            onPointerDownCapture={(event) => {
              armedAction.current = event.target instanceof Element ? event.target.closest<HTMLButtonElement>(".ow-act") : null;
            }}
          >
            {rows.map((row, index) => {
              const KindIcon = KIND_ICONS[row.kind];
              const subtitle = details.get(row.id) || undefined;
              const status = statusLabel(row);
              const closeBlocked = row.kind === "chart" && lastChart;
              const pinnedId = row.alwaysOnTop ? `${descBaseId}-pin-${row.id}` : undefined;
              const subId = subtitle ? `${descBaseId}-sub-${row.id}` : undefined;
              const statusId = status ? `${descBaseId}-status-${row.id}` : undefined;
              const describedBy = [pinnedId, subId, statusId].filter((id): id is string => id !== undefined).join(" ") || undefined;
              const rowTitle = row.status === "partial" ? `가려짐 ${Math.round(row.coveredFraction * 100)}%` : undefined;
              return (
                <li key={row.id} className="ow-row" data-window-row={row.id} data-status={row.status} title={rowTitle}>
                  <button
                    type="button"
                    className="ow-main"
                    data-open-window-main=""
                    aria-label={row.name}
                    aria-describedby={describedBy}
                    onClick={(event) => {
                      focusOpenWindow(row.id);
                      if (!event.shiftKey) close();
                    }}
                  >
                    <span className="ow-icon" aria-hidden="true"><KindIcon size={15} /></span>
                    <span className="ow-name">{row.name}</span>
                    {row.alwaysOnTop && <span id={pinnedId} className="ow-pinned">항상 위</span>}
                    {subtitle && <span id={subId} className="ow-sub">{subtitle}</span>}
                    <span
                      className="ow-link"
                      data-link={row.link ?? undefined}
                      title={row.link !== null ? "연동 색" : undefined}
                      aria-hidden="true"
                    />
                    {status ? (
                      <span id={statusId} className="ow-tag" data-status={row.status}>{status}</span>
                    ) : (
                      <span className="ow-tag" aria-hidden="true" />
                    )}
                  </button>
                  <span className="ow-quick">
                    {view.mode === "canvas" && (
                      <button
                        type="button"
                        className="ow-act"
                        aria-label={`${row.name} ${row.alwaysOnTop ? "항상 위 해제" : "항상 위"}`}
                        aria-pressed={row.alwaysOnTop}
                        title={row.alwaysOnTop ? "항상 위 해제" : "항상 위"}
                        onClick={(event) => {
                          if (!consumeArmedAction(event)) return;
                          toggleOpenWindowPin(row.id);
                        }}
                      >
                        <PinIcon size={13} filled={row.alwaysOnTop} />
                      </button>
                    )}
                    <button
                      type="button"
                      className="ow-act"
                      aria-label={`${row.name} 닫기`}
                      title={closeBlocked ? LAST_CHART_REASON : "닫기"}
                      disabled={closeBlocked}
                      onClick={(event) => {
                        if (!consumeArmedAction(event)) return;
                        closeRow(row, index);
                      }}
                    >
                      <CloseIcon size={13} />
                    </button>
                  </span>
                </li>
              );
            })}
            {rows.length === 0 && <li className="ow-empty">&ldquo;{query.trim()}&rdquo;에 맞는 창이 없습니다</li>}
          </ul>
          <div className="ow-foot">
            <button
              type="button"
              className={`ow-tidy${overlaps > 0 ? " ow-tidy-warn" : ""}`}
              disabled={view.mode === "dock"}
              title={view.mode === "dock" ? "도킹에는 겹침이 없습니다" : "가지런히 놓기"}
              onClick={() => {
                layoutCommands.resetPlacement();
                close();
              }}
            >
              <TidyIcon size={13} />
              <span>가지런히 놓기</span>
              {overlaps > 0 && <span className="ow-tidy-hint">겹침 {overlaps}</span>}
            </button>
            <span className="ow-hint">
              <Kbd variant="box">Shift</Kbd>
              <span>누른 채 고르면 열어 둠</span>
            </span>
          </div>
        </Popover>
      )}
    </div>
  );
}
