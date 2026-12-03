import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, type RefObject, useEffect, useRef, useState } from "react";
import type { SubErrorCode } from "../../api/generated/SubErrorCode";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import { getJson } from "../../api/http";
import { symbolInfoQuery, useSymbolInfo, useSymbolSearch } from "../../api/queries";
import type { WindowId } from "../../layout/kinds";
import { formatPercent } from "../../lib/format";
import { isIndexCode, isStockCode } from "../../lib/symbol";
import { useFeedLink } from "../../stores/kiwoomLink";
import { useSelectionStore } from "../../stores/selection";
import { useVenue } from "../../stores/ui";
import { useBookFeed } from "../book/useBookFeed";
import { feedDownText } from "../market-window/feedStatus";
import { CloseIcon } from "../icons";
import { FeedConnectGate } from "../market-window/MarketWindowGate";
import { EmptyState } from "../overlay/State";
import { dropPendingOpen, openResult } from "../screener/resultActions";
import { Segmented } from "../ui/Segmented";
import { useWindowVisible } from "../workspace/windowVisibility";
import "./tapeMatrix.css";

export type GridCols = "auto" | "2" | "3" | "4";

export interface TapeMatrixConfig {
  readonly cols: GridCols;
  readonly symbols: readonly SymbolCode[];
}

export const MAX_TAPE_MATRIX_SYMBOLS = 12;
const MIN_CARD_WIDTH = 160;
const GRID_GAP = 8;
const BODY_PAD_X = 20;
const DEFAULT_SYMBOLS: readonly SymbolCode[] = ["005930"];
const STORAGE_PREFIX = "vally:tape-matrix:";

export function maxFitColumns(bodyWidth: number): number {
  const inner = Math.max(0, bodyWidth - BODY_PAD_X);
  return Math.max(1, Math.min(4, Math.floor((inner + GRID_GAP) / (MIN_CARD_WIDTH + GRID_GAP))));
}

export function loadTapeMatrixConfig(id: WindowId): TapeMatrixConfig {
  try {
    const raw = localStorage.getItem(`${STORAGE_PREFIX}${id}`);
    if (!raw) return { cols: "auto", symbols: DEFAULT_SYMBOLS };
    const parsed = JSON.parse(raw) as Partial<TapeMatrixConfig>;
    const cols: GridCols = parsed.cols === "2" || parsed.cols === "3" || parsed.cols === "4" || parsed.cols === "auto" ? parsed.cols : "auto";
    const symbols = Array.isArray(parsed.symbols)
      ? parsed.symbols.filter(isStockCode).slice(0, MAX_TAPE_MATRIX_SYMBOLS)
      : DEFAULT_SYMBOLS;
    return { cols, symbols };
  } catch {
    return { cols: "auto", symbols: DEFAULT_SYMBOLS };
  }
}

export function saveTapeMatrixConfig(id: WindowId, config: TapeMatrixConfig): void {
  try {
    localStorage.setItem(`${STORAGE_PREFIX}${id}`, JSON.stringify(config));
  } catch {
  }
}

export type TapeMatrixAddResult = "added" | "duplicate" | "invalid" | "limit";

const tapeMatrixAdders = new Map<WindowId, (code: SymbolCode) => TapeMatrixAddResult>();

export function addSymbolToTapeMatrix(id: WindowId, code: SymbolCode): TapeMatrixAddResult {
  const normalized = code.trim().toUpperCase();
  if (!isStockCode(normalized)) return "invalid";
  const adder = tapeMatrixAdders.get(id);
  if (adder) return adder(normalized);
  const config = loadTapeMatrixConfig(id);
  if (config.symbols.includes(normalized)) return "duplicate";
  if (config.symbols.length >= MAX_TAPE_MATRIX_SYMBOLS) return "limit";
  saveTapeMatrixConfig(id, { ...config, symbols: [...config.symbols, normalized] });
  return "added";
}

export function priceToneClass(price: number, prevClose: number | null): string {
  if (prevClose === null || prevClose <= 0) return "";
  if (price > prevClose) return "tm-up";
  if (price < prevClose) return "tm-down";
  return "";
}

export function tapeRejectedMessage(code: SubErrorCode): string {
  switch (code) {
    case "realtime_limit":
      return "실시간 슬롯 한도 초과로 갱신이 제한됩니다";
    case "unknown_symbol":
      return "조회할 수 없는 종목입니다";
    case "kiwoom_unavailable":
      return "실시간 호가 서버에 연결할 수 없습니다";
    case "bad_request":
      return "잘못된 호가 구독 요청입니다";
  }
}

function TapeCard({
  code,
  index,
  total,
  windowId,
  scrollRoot,
  onMove,
  onRemove,
}: {
  code: SymbolCode;
  index: number;
  total: number;
  windowId: WindowId;
  scrollRoot: RefObject<HTMLDivElement | null>;
  onMove: (from: number, to: number) => void;
  onRemove: (code: SymbolCode) => void;
}) {
  const queryClient = useQueryClient();
  const venue = useVenue();
  const windowVisible = useWindowVisible();
  const cardRef = useRef<HTMLDivElement>(null);
  const [inView, setInView] = useState(true);

  useEffect(() => {
    const element = cardRef.current;
    if (!element || typeof IntersectionObserver !== "function") return;
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (entry) setInView(entry.isIntersecting);
      },
      { root: scrollRoot.current, rootMargin: "100px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [scrollRoot]);

  const info = useSymbolInfo(code).data;
  const feed = useBookFeed(code, venue, null, windowVisible && inView);
  const view = feed.book.phase === "empty" ? null : feed.book.view;
  const asks = (view?.asks ?? []).slice(0, 3).reverse();
  const bids = (view?.bids ?? []).slice(0, 3);
  const maxQty = Math.max(
    1,
    ...asks.map((l) => l.quantity),
    ...bids.map((l) => l.quantity),
  );
  const lastPrice = feed.lastPrice;
  const prevClose = feed.previousClose;
  const rate = lastPrice !== null && prevClose !== null && prevClose > 0 ? ((lastPrice - prevClose) / prevClose) * 100 : null;
  const askTotal = view?.totalAsk ?? 0;
  const bidTotal = view?.totalBid ?? 0;
  const ratio = askTotal > 0 ? (bidTotal / askTotal) * 100 : null;
  const disconnectedText = feed.downReason === "connection_limit" ? feedDownText(null, feed.downReason) : "실시간 끊김";

  return (
    <div ref={cardRef} className="tm-card" data-testid={`tape-card-${code}`}>
      <div className="tm-card-head">
        <button
          type="button"
          className="tm-card-title"
          onClick={() => void openResult(queryClient, code, windowId)}
          title={`${info?.name ?? code} (${code})`}
        >
          {info?.name ?? code}
        </button>
        <span className={`tm-card-price ${rate !== null && rate > 0 ? "tm-up" : rate !== null && rate < 0 ? "tm-down" : ""}`}>
          {lastPrice !== null ? lastPrice.toLocaleString("ko-KR") : "—"}
          {rate !== null ? ` (${formatPercent(rate)})` : ""}
        </span>
        <button type="button" className="tm-card-act" aria-label="앞으로 이동" disabled={index === 0} onClick={() => onMove(index, index - 1)}>‹</button>
        <button type="button" className="tm-card-act" aria-label="뒤로 이동" disabled={index === total - 1} onClick={() => onMove(index, index + 1)}>›</button>
        <button type="button" className="tm-card-act" aria-label={`${code} 제거`} onClick={() => onRemove(code)}><CloseIcon size={12} /></button>
      </div>
      {feed.rejected !== null && (
        <div
          className="tm-limit"
          data-testid={feed.rejected === "realtime_limit" ? `tape-limit-${code}` : `tape-rejected-${code}`}
        >
          {tapeRejectedMessage(feed.rejected)}
        </div>
      )}
      {feed.rejected === null && !feed.connected && (asks.length > 0 || bids.length > 0) && (
        <div className="tm-limit" data-testid={`tape-disconnected-${code}`}>{disconnectedText}</div>
      )}
      <div className="tm-book">
        {asks.length === 0 && bids.length === 0 ? (
          feed.snapshotFailed ? (
            <div className="tm-book-empty tm-book-error" data-testid={`tape-error-${code}`}>
              <span>받지 못했습니다</span>
              <button type="button" className="btn btn-sm" onClick={feed.retry}>다시 시도</button>
            </div>
          ) : feed.rejected !== null && feed.rejected !== "realtime_limit" ? (
            <div className="tm-book-empty">{tapeRejectedMessage(feed.rejected)}</div>
          ) : feed.rejected === null && !feed.connected ? (
            <div className="tm-book-empty" data-testid={`tape-disconnected-${code}`}>{disconnectedText}</div>
          ) : (
            <div className="tm-book-empty">호가 대기 중</div>
          )
        ) : (
          <>
            {asks.map((level, i) => {
              const qty = level.quantity;
              const width = Math.round((qty / maxQty) * 100);
              return (
                <div key={`a-${i}`} className="tm-lvl">
                  <div className="tm-bar-wrap" style={{ justifyContent: "flex-end" }}>
                    <div className="tm-bar-ask" style={{ width: `${width}%` }} />
                    <span className="tm-qty">{qty > 0 ? qty.toLocaleString("ko-KR") : "—"}</span>
                  </div>
                  <span className={`tm-px ${priceToneClass(level.price, prevClose)}`}>{level.price.toLocaleString("ko-KR")}</span>
                  <span />
                </div>
              );
            })}
            {bids.map((level, i) => {
              const qty = level.quantity;
              const width = Math.round((qty / maxQty) * 100);
              return (
                <div key={`b-${i}`} className="tm-lvl">
                  <span />
                  <span className={`tm-px ${priceToneClass(level.price, prevClose)}`}>{level.price.toLocaleString("ko-KR")}</span>
                  <div className="tm-bar-wrap">
                    <div className="tm-bar-bid" style={{ width: `${width}%` }} />
                    <span className="tm-qty">{qty > 0 ? qty.toLocaleString("ko-KR") : "—"}</span>
                  </div>
                </div>
              );
            })}
          </>
        )}
      </div>
      <div className="tm-card-foot">
        <span>매수/매도비 {ratio !== null ? `${ratio.toFixed(0)}%` : "—"}</span>
        <span>총잔량 {bidTotal.toLocaleString("ko-KR")} / {askTotal.toLocaleString("ko-KR")}</span>
      </div>
    </div>
  );
}

const COL_PRESETS: readonly { readonly id: GridCols; readonly label: string }[] = [
  { id: "auto", label: "자동" },
  { id: "2", label: "2열" },
  { id: "3", label: "3열" },
  { id: "4", label: "4열" },
];

export function TapeMatrixWindow({ id }: { id: WindowId }) {
  const queryClient = useQueryClient();
  const link = useFeedLink();
  const connected = link === null || link.state === "connected";
  const [config, setConfig] = useState<TapeMatrixConfig>(() => loadTapeMatrixConfig(id));
  const symbolsRef = useRef(config.symbols);
  symbolsRef.current = config.symbols;
  const bodyRef = useRef<HTMLDivElement>(null);
  const [bodyWidth, setBodyWidth] = useState(720);
  const [draft, setDraft] = useState("");
  const [adding, setAdding] = useState(false);
  const [suggestOpen, setSuggestOpen] = useState(false);
  const trimmedDraft = draft.trim();
  const searchQuery = useSymbolSearch(suggestOpen && trimmedDraft.length > 0 ? trimmedDraft : "");
  const suggestions = (searchQuery.data?.rows ?? [])
    .filter((row) => !isIndexCode(row.code) && isStockCode(row.code))
    .slice(0, 6);

  useEffect(() => {
    saveTapeMatrixConfig(id, config);
  }, [id, config]);

  useEffect(() => {
    tapeMatrixAdders.set(id, (code) => {
      if (symbolsRef.current.includes(code)) return "duplicate";
      if (symbolsRef.current.length >= MAX_TAPE_MATRIX_SYMBOLS) return "limit";
      setConfig((prev) => {
        if (prev.symbols.includes(code) || prev.symbols.length >= MAX_TAPE_MATRIX_SYMBOLS) return prev;
        return { ...prev, symbols: [...prev.symbols, code] };
      });
      return "added";
    });
    return () => {
      tapeMatrixAdders.delete(id);
    };
  }, [id]);

  useEffect(() => dropPendingOpen, []);

  useEffect(() => {
    const element = bodyRef.current;
    if (!element) return;
    const sync = () => {
      if (element.clientWidth > 0) setBodyWidth(element.clientWidth);
    };
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const fitCols = maxFitColumns(bodyWidth);
  const effectiveCols = config.cols === "auto" ? null : Math.min(Number(config.cols), fitCols);

  const appendVerifiedSymbol = (code: SymbolCode, displayName?: string) => {
    if (config.symbols.includes(code)) {
      const label = displayName ? `${displayName}(${code})` : code;
      useSelectionStore.getState().showToast(`${label}는 이미 호가 미니 그리드에 있습니다`);
      setDraft("");
      setSuggestOpen(false);
      return;
    }
    if (config.symbols.length >= MAX_TAPE_MATRIX_SYMBOLS) {
      useSelectionStore.getState().showToast(`최대 ${MAX_TAPE_MATRIX_SYMBOLS}종목까지 감시할 수 있습니다`);
      setSuggestOpen(false);
      return;
    }
    setConfig((prev) =>
      prev.symbols.includes(code) || prev.symbols.length >= MAX_TAPE_MATRIX_SYMBOLS
        ? prev
        : { ...prev, symbols: [...prev.symbols, code] },
    );
    setDraft("");
    setSuggestOpen(false);
  };

  const addSymbol = async (event: FormEvent) => {
    event.preventDefault();
    if (adding) return;
    const raw = draft.trim();
    if (raw === "") {
      useSelectionStore.getState().showToast("종목코드나 종목명을 입력하세요");
      return;
    }
    const upper = raw.toUpperCase();
    setAdding(true);
    try {
      if (isStockCode(upper)) {
        if (config.symbols.includes(upper)) {
          useSelectionStore.getState().showToast(`${upper}는 이미 호가 미니 그리드에 있습니다`);
          setDraft("");
          setSuggestOpen(false);
          return;
        }
        const info = await queryClient.fetchQuery(symbolInfoQuery(upper));
        if (isIndexCode(info.code)) {
          useSelectionStore.getState().showToast("지수는 호가 미니 그리드에 추가할 수 없습니다");
          return;
        }
        appendVerifiedSymbol(info.code, info.name);
        return;
      }
      const rows = await queryClient.fetchQuery({
        queryKey: ["symbols-exact", raw],
        queryFn: ({ signal }) => getJson<SymbolInfo[]>(`/api/symbols?q=${encodeURIComponent(raw)}`, signal),
        staleTime: 60_000,
      });
      const match = rows.find((row) => !isIndexCode(row.code) && isStockCode(row.code));
      if (!match) {
        useSelectionStore.getState().showToast("맞는 종목을 찾지 못했습니다");
        return;
      }
      appendVerifiedSymbol(match.code, match.name);
    } catch {
      useSelectionStore.getState().showToast("없는 종목코드입니다");
    } finally {
      setAdding(false);
    }
  };

  const removeSymbol = (code: SymbolCode) => {
    setConfig((prev) => ({ ...prev, symbols: prev.symbols.filter((s) => s !== code) }));
  };

  const moveSymbol = (from: number, to: number) => {
    setConfig((prev) => {
      if (to < 0 || to >= prev.symbols.length) return prev;
      const next = [...prev.symbols];
      const [picked] = next.splice(from, 1);
      if (picked === undefined) return prev;
      next.splice(to, 0, picked);
      return { ...prev, symbols: next };
    });
  };

  return (
    <div className="tm-window" data-testid="tape-matrix-window">
      <div className="tm-head">
        <Segmented
          label="그리드 열 수"
          mode="pressed"
          size="xs"
          value={config.cols}
          options={COL_PRESETS.map((preset) => {
            const disabled = preset.id !== "auto" && Number(preset.id) > fitCols;
            return {
              value: preset.id,
              label: preset.label,
              disabled,
              title: disabled ? "창이 좁음" : undefined,
            };
          })}
          onChange={(cols) => setConfig((prev) => ({ ...prev, cols }))}
        />
        <form className="tm-add-form" onSubmit={(event) => void addSymbol(event)}>
          <div className="tm-search-wrap">
            <input
              type="text"
              className="tm-input"
              placeholder="종목명·코드"
              aria-label="종목코드 추가"
              value={draft}
              onFocus={() => setSuggestOpen(true)}
              onBlur={() => setTimeout(() => setSuggestOpen(false), 120)}
              onChange={(e) => {
                setDraft(e.target.value);
                setSuggestOpen(true);
              }}
            />
            {suggestOpen && trimmedDraft.length > 0 && suggestions.length > 0 && (
              <div className="tm-suggest" role="listbox" aria-label="종목 검색 결과">
                {suggestions.map((row) => (
                  <button
                    key={row.code}
                    type="button"
                    role="option"
                    aria-selected={false}
                    className="tm-suggest-item"
                    onMouseDown={(event) => {
                      event.preventDefault();
                      appendVerifiedSymbol(row.code, row.name);
                    }}
                  >
                    <span className="tm-suggest-name">{row.name}</span>
                    <span className="tm-suggest-code">{row.code}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
          <button type="submit" className="tm-add-btn" disabled={adding}>추가</button>
        </form>
        <span className="tm-spacer" />
        <span className="tm-meta">{config.symbols.length}종목 동시 감시</span>
      </div>
      <div ref={bodyRef} className="tm-body">
        {!connected ? (
          <FeedConnectGate message={link?.message} />
        ) : config.symbols.length === 0 ? (
          <EmptyState title="감시할 종목을 추가해 주세요" />
        ) : (
          <div
            className="tm-grid"
            data-cols={config.cols}
            data-effective-cols={effectiveCols ?? "auto"}
            data-testid="tape-matrix-grid"
            style={effectiveCols !== null ? { gridTemplateColumns: `repeat(${effectiveCols}, minmax(0, 1fr))` } : undefined}
          >
            {config.symbols.map((code, index) => (
              <TapeCard
                key={code}
                code={code}
                index={index}
                total={config.symbols.length}
                windowId={id}
                scrollRoot={bodyRef}
                onMove={moveSymbol}
                onRemove={removeSymbol}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
