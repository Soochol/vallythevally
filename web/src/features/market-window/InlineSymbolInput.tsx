import { useQueryClient } from "@tanstack/react-query";
import { type FocusEvent, Fragment, type KeyboardEvent, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { LinkColor } from "../../api/generated/LinkColor";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import { ApiRequestError } from "../../api/http";
import { type SearchResult, symbolInfoQuery, symbolSearchQuery, useSymbolInfos, useSymbolSearch } from "../../api/queries";
import type { WindowId } from "../../layout/kinds";
import { isEtfOrEtn, isIndexCode, isStockCode, KIND_LABEL, MARKET_LABEL } from "../../lib/symbol";
import { touchWindow } from "../../stores/activeWindow";
import { isFollowsWindow, isWindowLocked, linkLabel, useLayoutStore, type WindowState } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { symbolDragProps, useSymbolDragStore } from "../../stores/symbolDrag";
import { useUiStore } from "../../stores/ui";
import { useActiveWatchlist } from "../../stores/watchlist";
import { Popover } from "../overlay/Popover";
import { highlight, normalizeQuery } from "../search/highlight";
import { GROUP_LABEL, searchList, type SearchRow } from "../search/searchList";

export interface InlineSymbolInputProps {
  readonly windowId: WindowId;
  readonly code: SymbolCode | null;
  readonly name: string | null;
  readonly allowIndex?: boolean;
  readonly placeholder?: string;
  readonly className?: string;
  readonly testId?: string;
}

interface ScopeBanner {
  readonly tone: "link" | "locked" | "unlinked";
  readonly link: LinkColor | null;
  readonly text: string;
}

const MAX_DROPDOWN_ROWS = 12;

function isEligibleSymbol(info: SymbolInfo, allowIndex: boolean): boolean {
  return allowIndex || (!isIndexCode(info.code) && info.kind !== "index");
}

function resolveScopeBanner(
  windows: readonly WindowState[],
  lockedWindows: readonly WindowId[],
  windowId: WindowId,
): ScopeBanner {
  const win = windows.find((w) => w.id === windowId);
  if (win && isWindowLocked(win, lockedWindows)) {
    return { tone: "locked", link: win.link, text: "고정됨 · 이 창만 변경" };
  }
  if (!win || win.link === null) {
    return { tone: "unlinked", link: null, text: "미연동 · 이 창만 변경" };
  }
  const count = windows.filter(
    (w) => w.link === win.link && isFollowsWindow(w) && !isWindowLocked(w, lockedWindows),
  ).length;
  const label = linkLabel(win.link);
  return {
    tone: "link",
    link: win.link,
    text: count > 1 ? `${label}그룹 · ${count}개 창 함께 이동` : `${label}그룹 · 이 창만 사용`,
  };
}

function metaOf(info: SymbolInfo): string {
  return info.kind === "index" || isEtfOrEtn(info.kind) ? KIND_LABEL[info.kind] : MARKET_LABEL[info.market];
}

function Highlighted({ text, query }: { readonly text: string; readonly query: string }) {
  return (
    <>
      {highlight(text, query).map((segment, index) => (
        segment.match ? <mark key={index} className="inline-sym-mark">{segment.text}</mark> : <Fragment key={index}>{segment.text}</Fragment>
      ))}
    </>
  );
}

export function InlineSymbolInput({
  windowId,
  code,
  name,
  allowIndex = false,
  placeholder = "",
  className,
  testId,
}: InlineSymbolInputProps) {
  const [editing, setEditing] = useState(false);
  const [input, setInput] = useState("");
  const [untouched, setUntouched] = useState(true);
  const [navigated, setNavigated] = useState(false);
  const [active, setActive] = useState(0);
  const [resolving, setResolving] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  const triggerRef = useRef<HTMLButtonElement>(null);
  const anchorRef = useRef<HTMLSpanElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const requestId = useRef(0);
  const resolvingRef = useRef(false);
  const draggingRef = useRef(false);
  const pressingPanelRef = useRef(false);
  const pressAbort = useRef<AbortController | null>(null);

  const queryClient = useQueryClient();
  const ids = useId();
  const listboxId = `${ids}-list`;
  const optionId = (index: number) => `${ids}-opt-${index}`;

  const windows = useLayoutStore((s) => s.layout.windows);
  const lockedWindows = useLayoutStore((s) => s.lockedWindows);
  const watchlist = useActiveWatchlist();
  const recentCodes = useUiStore((s) => s.prefs.recentSymbols);

  const watch = useSymbolInfos(editing ? watchlist.symbols : []);
  const recent = useSymbolInfos(editing ? recentCodes : []);

  const query = untouched ? "" : normalizeQuery(input);
  const search = useSymbolSearch(editing ? query : "");
  const searchFailed = search.isError && query !== "" && search.query === query && !resolving;

  const scope = useMemo(
    () => resolveScopeBanner(windows, lockedWindows, windowId),
    [windows, lockedWindows, windowId],
  );

  const list = useMemo(() => {
    const filteredWatch = watch.filter((info) => isEligibleSymbol(info, allowIndex));
    const filteredRecent = recent.filter((info) => isEligibleSymbol(info, allowIndex));
    const filteredResult: SearchResult | undefined = search.data
      ? { ...search.data, rows: search.data.rows.filter((info) => isEligibleSymbol(info, allowIndex)) }
      : undefined;
    const raw = searchList(query, { watch: filteredWatch, recent: filteredRecent }, filteredResult);
    return {
      ...raw,
      rows: raw.rows.slice(0, MAX_DROPDOWN_ROWS),
    };
  }, [watch, recent, search.data, query, allowIndex]);

  const activeIndex = list.selectable && list.rows.length > 0 ? Math.min(active, list.rows.length - 1) : -1;
  const selected: SearchRow | undefined = activeIndex >= 0 ? list.rows[activeIndex] : undefined;

  const clearPress = () => {
    pressingPanelRef.current = false;
    pressAbort.current?.abort();
    pressAbort.current = null;
  };

  useEffect(() => {
    if (!dragging) return;
    const finishDrag = () => {
      if (!draggingRef.current) return;
      draggingRef.current = false;
      if (useSymbolDragStore.getState().payload !== null) {
        useSymbolDragStore.getState().end();
      }
      closeEdit(false);
    };
    const unsubscribe = useSymbolDragStore.subscribe((state) => {
      if (state.payload === null) finishDrag();
    });
    window.addEventListener("dragend", finishDrag, true);
    window.addEventListener("drop", finishDrag, false);
    if (useSymbolDragStore.getState().payload === null) finishDrag();
    return () => {
      unsubscribe();
      window.removeEventListener("dragend", finishDrag, true);
      window.removeEventListener("drop", finishDrag, false);
    };
  }, [dragging]);

  useEffect(() => () => {
    requestId.current += 1;
    resolvingRef.current = false;
    clearPress();
    if (draggingRef.current) {
      draggingRef.current = false;
      useSymbolDragStore.getState().end();
    }
  }, []);

  useLayoutEffect(() => {
    if (!editing) return;
    const node = inputRef.current;
    if (!node) return;
    node.focus();
    node.select();
  }, [editing]);

  useEffect(() => {
    setActive(0);
  }, [query, search.data]);

  useEffect(() => {
    if (!editing || activeIndex < 0) return;
    document.getElementById(optionId(activeIndex))?.scrollIntoView?.({ block: "nearest" });
  }, [editing, activeIndex, ids, list.rows.length]);

  const displayText = code !== null ? (name ?? code) : placeholder;

  const focusTrigger = () => {
    const selector = `[data-inline-symbol-trigger="${windowId}"]`;
    queueMicrotask(() => {
      const target = triggerRef.current?.isConnected ? triggerRef.current : document.querySelector<HTMLElement>(selector);
      target?.focus();
    });
  };

  const startEdit = () => {
    touchWindow(windowId);
    requestId.current += 1;
    resolvingRef.current = false;
    draggingRef.current = false;
    clearPress();
    setInput(code !== null ? (name ?? code) : "");
    setUntouched(true);
    setNavigated(false);
    setActive(0);
    setResolving(false);
    setDragging(false);
    setErrorText(null);
    setEditing(true);
  };

  const closeEdit = (restoreTriggerFocus = false) => {
    requestId.current += 1;
    resolvingRef.current = false;
    draggingRef.current = false;
    clearPress();
    setEditing(false);
    setResolving(false);
    setDragging(false);
    setErrorText(null);
    if (restoreTriggerFocus) focusTrigger();
  };

  const commit = (info: SymbolInfo) => {
    if (!isEligibleSymbol(info, allowIndex)) {
      useSelectionStore.getState().showToast("이 창은 주식만 볼 수 있습니다");
      setErrorText("이 창은 주식만 볼 수 있습니다");
      return;
    }
    queryClient.setQueryData(["symbol", info.code], info);
    const { notice } = useLayoutStore.getState().commitInlineSymbol(windowId, info);
    useUiStore.getState().pushRecent(info.code);
    if (notice) useSelectionStore.getState().showToast(notice);
    closeEdit(true);
  };

  const handleEnter = async () => {
    if (resolvingRef.current) return;
    if ((untouched || query === "") && !navigated) {
      closeEdit(true);
      return;
    }
    if (list.selectable && selected) {
      commit(selected.info);
      return;
    }
    if (query === "") {
      closeEdit(true);
      return;
    }
    const token = ++requestId.current;
    resolvingRef.current = true;
    setResolving(true);
    setErrorText(null);
    try {
      if (isStockCode(query)) {
        try {
          const info = await queryClient.fetchQuery(symbolInfoQuery(query));
          if (requestId.current !== token) return;
          resolvingRef.current = false;
          commit(info);
          return;
        } catch (err) {
          if (requestId.current !== token) return;
          const missing = err instanceof ApiRequestError && (err.code === "unknown_symbol" || err.code === "not_found");
          if (!missing) throw err;
        }
      }
      const fetched = await queryClient.fetchQuery(symbolSearchQuery(query));
      if (requestId.current !== token) return;
      resolvingRef.current = false;
      const eligible = fetched.rows.find((info) => isEligibleSymbol(info, allowIndex));
      if (eligible) {
        commit(eligible);
        return;
      }
      setResolving(false);
      setErrorText(fetched.rows.length > 0 && !allowIndex ? "이 창은 주식만 볼 수 있습니다" : "일치하는 종목이 없습니다");
    } catch {
      if (requestId.current !== token) return;
      resolvingRef.current = false;
      setResolving(false);
      setErrorText("종목을 찾지 못했습니다");
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    event.stopPropagation();
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape") {
      event.preventDefault();
      closeEdit(true);
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (list.selectable && list.rows.length > 0) {
        setNavigated(true);
        const step = event.key === "ArrowDown" ? 1 : -1;
        setActive((Math.max(activeIndex, 0) + step + list.rows.length) % list.rows.length);
      }
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      void handleEnter();
    }
  };

  const onBlur = (event: FocusEvent<HTMLElement>) => {
    if (draggingRef.current || pressingPanelRef.current) return;
    const related = event.relatedTarget as Node | null;
    if (related && (anchorRef.current?.contains(related) || panelRef.current?.contains(related))) return;
    closeEdit(false);
  };

  if (!editing) {
    const triggerDrag = code !== null && name !== null && name !== ""
      ? symbolDragProps({ code, name, sourceWindow: windowId })
      : undefined;
    return (
      <button
        ref={triggerRef}
        type="button"
        className={className ? `inline-sym-trigger ${className}` : "inline-sym-trigger"}
        data-testid={testId}
        data-inline-symbol-trigger={windowId}
        data-chart-control=""
        title={displayText ? `${displayText} · 눌러서 종목 변경` : "종목 입력"}
        {...triggerDrag}
        onPointerDown={(event) => event.stopPropagation()}
        onContextMenu={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation();
          startEdit();
        }}
      >
        {displayText}
      </button>
    );
  }

  const dropdown = (
    <Popover
      solid
      panelRef={panelRef}
      anchor={anchorRef}
      isInside={(target) => anchorRef.current?.contains(target) === true}
      focus={false}
      restoreFocus={false}
      placement="bottom"
      onClose={(reason) => {
        if (draggingRef.current) return;
        closeEdit(reason === "escape");
      }}
      onMouseDown={(event) => {
        if (event.target instanceof Element && event.target.closest("[draggable='true']") !== null) {
          clearPress();
          pressingPanelRef.current = true;
          const controller = new AbortController();
          pressAbort.current = controller;
          window.addEventListener("mouseup", clearPress, { capture: true, once: true, signal: controller.signal });
          window.addEventListener("dragend", clearPress, { capture: true, once: true, signal: controller.signal });
          return;
        }
        event.preventDefault();
      }}
      onPointerDown={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.stopPropagation()}
      onFocus={(event) => {
        if (event.target === panelRef.current) inputRef.current?.focus();
      }}
      onBlur={onBlur}
      className="inline-sym-pop"
      data-chart-control=""
      data-testid="inline-symbol-popover"
      data-dragging={dragging ? "" : undefined}
    >
      <div
        className="inline-sym-scope"
        data-tone={scope.tone}
        data-link={scope.link ?? undefined}
        data-testid="inline-symbol-scope"
      >
        {scope.tone === "link" && scope.link !== null && (
          <span className="inline-sym-dot" data-link={scope.link} aria-hidden="true" />
        )}
        <span>{scope.text}</span>
      </div>
      {errorText !== null && (
        <div className="inline-sym-error" role="alert" data-testid="inline-symbol-error">
          {errorText}
        </div>
      )}
      <div id={listboxId} role="listbox" aria-label="종목 목록" className="inline-sym-list">
        {searchFailed ? (
          errorText === null ? <div className="inline-sym-empty" role="alert">종목 검색에 실패했습니다</div> : null
        ) : resolving || (!list.selectable && list.rows.length === 0) ? (
          <div className="inline-sym-empty">종목 찾는 중…</div>
        ) : list.rows.length === 0 ? (
          <div className="inline-sym-empty">
            {query === "" ? "관심종목이나 최근 본 종목이 없습니다" : "일치하는 종목이 없습니다"}
          </div>
        ) : (
          list.rows.map((row, index) => {
            const showGroup = index === 0 || list.rows[index - 1]!.group !== row.group;
            const rowDrag = list.selectable
              ? symbolDragProps({ code: row.info.code, name: row.info.name, sourceWindow: windowId })
              : null;
            return (
              <Fragment key={row.info.code}>
                {showGroup && <div className="inline-sym-group">{GROUP_LABEL[row.group]}</div>}
                <button
                  id={optionId(index)}
                  type="button"
                  role="option"
                  aria-selected={index === activeIndex}
                  aria-disabled={!list.selectable ? "true" : undefined}
                  className="inline-sym-row"
                  data-active={index === activeIndex ? "" : undefined}
                  data-stale={!list.selectable ? "" : undefined}
                  data-code={row.info.code}
                  draggable={rowDrag ? true : undefined}
                  onDragStart={rowDrag ? (event) => {
                    draggingRef.current = true;
                    rowDrag.onDragStart(event);
                    setDragging(true);
                  } : undefined}
                  onDragEnd={rowDrag || dragging ? () => {
                    if (rowDrag) rowDrag.onDragEnd();
                    else useSymbolDragStore.getState().end();
                    closeEdit(false);
                  } : undefined}
                  onMouseEnter={() => {
                    if (!list.selectable) return;
                    setActive(index);
                    setNavigated(true);
                  }}
                  onClick={() => {
                    if (!list.selectable) return;
                    commit(row.info);
                  }}
                >
                  <span className="inline-sym-row-name">
                    <Highlighted text={row.info.name} query={query} />
                  </span>
                  <span className="inline-sym-row-code">
                    <Highlighted text={row.info.code} query={query} />
                  </span>
                  <span className="inline-sym-row-meta">{metaOf(row.info)}</span>
                </button>
              </Fragment>
            );
          })
        )}
      </div>
    </Popover>
  );

  return (
    <span
      ref={anchorRef}
      className={className ? `inline-sym-wrap ${className}` : "inline-sym-wrap"}
      data-chart-escape-owner=""
      data-chart-control=""
      data-inline-symbol-editing=""
      onPointerDown={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.stopPropagation()}
    >
      <input
        ref={inputRef}
        type="text"
        role="combobox"
        aria-expanded="true"
        aria-autocomplete="list"
        aria-controls={listboxId}
        aria-activedescendant={activeIndex >= 0 ? optionId(activeIndex) : undefined}
        aria-label="종목 입력"
        data-testid={testId ? `${testId}-input` : "inline-symbol-input"}
        className="inline-sym-input"
        value={input}
        placeholder="종목명·코드"
        onChange={(event) => {
          requestId.current += 1;
          resolvingRef.current = false;
          setResolving(false);
          setInput(event.target.value);
          setUntouched(false);
          setNavigated(false);
          setErrorText(null);
        }}
        onKeyDown={onKeyDown}
        onBlur={onBlur}
      />
      {createPortal(dropdown, document.body)}
    </span>
  );
}
